export * as SessionHistory from "./history"

import { TokenTrace } from "../token-trace/token-trace"
import { and, asc, count, desc, eq, gt, lte, max, ne, notInArray, or, sql } from "drizzle-orm"
import { Cause, DateTime, Effect, Schema } from "effect"
import { Database } from "../database/database"
import { Hash } from "../util/hash"
import { MessageDecodeError } from "./error"
import { SessionMessage } from "./message"
import { SessionSchema } from "./schema"
import { SessionCompactionTable, SessionContextEpochTable, SessionMessageTable } from "./sql"
import { Log } from "@novaclaw/schema/log"

type DatabaseService = Database.Interface["db"]
type MessageRow = typeof SessionMessageTable.$inferSelect
type CompactionRow = typeof SessionCompactionTable.$inferSelect
export type Compaction = CompactionRow

const decode = Schema.decodeUnknownEffect(SessionMessage.Message)

const decodeMessageRow = (row: MessageRow) =>
  decode({ ...row.data, id: row.id, type: row.type }).pipe(
    Effect.mapError(
      () =>
        new MessageDecodeError({
          sessionID: SessionSchema.ID.make(row.session_id),
          messageID: SessionMessage.ID.make(row.id),
        }),
    ),
  )

const CLEAR_BATCH = 500

export const clearMessages = (db: DatabaseService, sessionID: SessionSchema.ID): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* TokenTrace.forget(db, sessionID)
    for (;;) {
      const batch = yield* db
        .select({ seq: SessionMessageTable.seq })
        .from(SessionMessageTable)
        .where(eq(SessionMessageTable.session_id, sessionID))
        .orderBy(asc(SessionMessageTable.seq))
        .limit(CLEAR_BATCH)
        .all()
        .pipe(Effect.orDie)
      if (batch.length === 0) break
      const last = batch[batch.length - 1]!.seq
      yield* db
        .delete(SessionMessageTable)
        .where(and(eq(SessionMessageTable.session_id, sessionID), lte(SessionMessageTable.seq, last)))
        .run()
        .pipe(Effect.orDie)
      yield* Effect.yieldNow
    }
  }).pipe(Effect.orDie)

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonical(item)]),
  )
}

const semanticData = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(semanticData)
  if (value === null || typeof value !== "object") return value
  const record = value as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => !(record.type === "tool" && key === "title"))
      .map(([key, item]) => [key, semanticData(item)]),
  )
}

export const canonicalPrefixHash = (
  rows: readonly Pick<MessageRow, "id" | "type" | "seq" | "time_created" | "time_updated" | "data">[],
) =>
  Hash.sha256(
    JSON.stringify(
      rows.map((row) =>
        canonical({
          id: row.id,
          type: row.type,
          seq: row.seq,
          time_created: row.time_created,
          data: semanticData(row.data),
        }),
      ),
    ),
  )

const completionBeforeHash = (row: MessageRow, compactedAt: number): MessageRow => {
  if (row.time_updated < compactedAt) return row
  const data = row.data as Record<string, unknown>
  const time = data.time
  if (time === null || typeof time !== "object" || !("completed" in time)) return row
  const { completed: _completed, ...beforeCompletion } = time as Record<string, unknown>
  return { ...row, data: { ...data, time: beforeCompletion } as MessageRow["data"] }
}

const PREFIX_EXCLUDED_TYPES: SessionMessage.Type[] = ["compaction", "compaction-status"]

let prefixReads = 0

export const prefixReadCount = () => prefixReads

export const prefixHash = Effect.fn("SessionHistory.prefixHash")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  prefixSeq: number,
  compactedAt?: number,
) {
  prefixReads++
  const rows = yield* db
    .select()
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, sessionID),
        lte(SessionMessageTable.seq, prefixSeq),
        notInArray(SessionMessageTable.type, PREFIX_EXCLUDED_TYPES),
      ),
    )
    .orderBy(asc(SessionMessageTable.seq))
    .all()
    .pipe(Effect.orDie)
  return canonicalPrefixHash(
    compactedAt === undefined ? rows : rows.map((row) => completionBeforeHash(row, compactedAt)),
  )
})

const fingerprintFaults = new Set<string>()

const PREFIX_VERDICT_LIMIT = 512

const prefixVerdicts = new Map<string, { readonly fingerprint: string; readonly matches: boolean }>()

export const prefixFingerprint = (db: DatabaseService, sessionID: SessionSchema.ID, prefixSeq: number) =>
  Effect.suspend(() =>
    db
      .select({
        rows: count(),
        updatedSum: sql<string | null>`cast(sum(${SessionMessageTable.time_updated}) as text)`,
        updatedMax: max(SessionMessageTable.time_updated),
      })
      .from(SessionMessageTable)
      .where(
        and(
          eq(SessionMessageTable.session_id, sessionID),
          lte(SessionMessageTable.seq, prefixSeq),
          notInArray(SessionMessageTable.type, PREFIX_EXCLUDED_TYPES),
        ),
      )
      .get(),
  ).pipe(
    Effect.map((found) => `${found?.rows ?? 0}:${found?.updatedSum ?? "0"}:${found?.updatedMax ?? 0}`),
    Effect.catchCause((cause) =>
      Effect.suspend(() => {
        const detail = Cause.squash(cause)
        const message = detail instanceof Error ? detail.message : String(detail)
        const key = `${sessionID}|${message}`
        if (fingerprintFaults.has(key)) return Effect.succeed(undefined)
        fingerprintFaults.add(key)
        if (fingerprintFaults.size > PREFIX_VERDICT_LIMIT) fingerprintFaults.delete(fingerprintFaults.keys().next().value!)
        return Log.event("session.compaction.fingerprint.failed", {
          "session.id": sessionID,
          "session.cause": Log.fault(detail),
        }).pipe(Effect.as(undefined))
      }),
    ),
  )

const rememberVerdict = (key: string, fingerprint: string, matches: boolean) => {
  prefixVerdicts.delete(key)
  prefixVerdicts.set(key, { fingerprint, matches })
  if (prefixVerdicts.size > PREFIX_VERDICT_LIMIT) prefixVerdicts.delete(prefixVerdicts.keys().next().value!)
}

export const latestCompaction = Effect.fnUntraced(function* (db: DatabaseService, sessionID: SessionSchema.ID) {
  const row = yield* db
    .select()
    .from(SessionCompactionTable)
    .where(eq(SessionCompactionTable.session_id, sessionID))
    .orderBy(desc(SessionCompactionTable.seq))
    .limit(1)
    .get()
    .pipe(Effect.orDie)
  if (!row) return
  const key = `${row.id}|${row.prefix_seq}|${row.prefix_hash}|${row.time_created}`
  const fingerprint = yield* prefixFingerprint(db, sessionID, row.prefix_seq)
  const known = fingerprint === undefined ? undefined : prefixVerdicts.get(key)
  if (fingerprint !== undefined && known?.fingerprint === fingerprint) return known.matches ? row : undefined
  const actual = yield* prefixHash(db, sessionID, row.prefix_seq)
  const matches =
    actual === row.prefix_hash ||
    (yield* prefixHash(db, sessionID, row.prefix_seq, row.time_created)) === row.prefix_hash
  if (fingerprint !== undefined) rememberVerdict(key, fingerprint, matches)
  if (matches) return row
  yield* Log.event("session.compaction.stale.rejected", {
    "session.id": sessionID,
    "session.compaction.id": row.id,
    "session.prefix.seq": row.prefix_seq,
    "session.hash.expected": row.prefix_hash,
    "session.hash.actual": actual,
  })
})

const messageRows = Effect.fnUntraced(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  compaction: CompactionRow | undefined,
  baselineSeq?: number,
) {
  return yield* db
    .select()
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, sessionID),
        compaction
          ? or(
              gt(SessionMessageTable.seq, compaction.prefix_seq),
              baselineSeq === undefined
                ? undefined
                : and(eq(SessionMessageTable.type, "system"), gt(SessionMessageTable.seq, baselineSeq)),
            )
          : undefined,
        baselineSeq === undefined
          ? undefined
          : or(ne(SessionMessageTable.type, "system"), gt(SessionMessageTable.seq, baselineSeq)),
      ),
    )
    .orderBy(asc(SessionMessageTable.seq))
    .all()
    .pipe(Effect.orDie)
})

const compactionEntry = (row: CompactionRow) => ({
  seq: row.prefix_seq,
  message: SessionMessage.Compaction.make({
    id: row.id,
    type: "compaction",
    reason: row.reason,
    summary: row.summary,
    recent: row.recent,
    generatedChars: row.summary.length,
    ...(row.metadata === null ? {} : { metadata: row.metadata }),
    time: { created: DateTime.makeUnsafe(row.time_created), completed: DateTime.makeUnsafe(row.time_created) },
  }),
})

const projectedEntries = Effect.fnUntraced(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  baselineSeq?: number,
  knownCompaction?: CompactionRow | null,
) {
  const compaction =
    knownCompaction === undefined ? yield* latestCompaction(db, sessionID) : (knownCompaction ?? undefined)
  const entries = yield* Effect.forEach(yield* messageRows(db, sessionID, compaction, baselineSeq), (row) =>
    decodeMessageRow(row).pipe(Effect.map((message) => ({ seq: row.seq, message }))),
  )
  if (!compaction) return entries
  if (entries.some((entry) => entry.message.id === compaction.id)) return entries
  const overlay = compactionEntry(compaction)
  const before = entries.filter((entry) => entry.seq <= compaction.prefix_seq)
  const after = entries.filter((entry) => entry.seq > compaction.prefix_seq)
  return [...before, overlay, ...after]
})

export const load = Effect.fn("SessionHistory.load")(function* (db: DatabaseService, sessionID: SessionSchema.ID) {
  const epoch = yield* db
    .select({ baselineSeq: SessionContextEpochTable.baseline_seq })
    .from(SessionContextEpochTable)
    .where(eq(SessionContextEpochTable.session_id, sessionID))
    .get()
    .pipe(Effect.orDie)
  return (yield* projectedEntries(db, sessionID, epoch?.baselineSeq)).map((entry) => entry.message)
})

export const loadForRunner = Effect.fn("SessionHistory.loadForRunner")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  baselineSeq: number,
) {
  return (yield* entriesForRunner(db, sessionID, baselineSeq)).map((entry) => entry.message)
})

export const entriesForRunner = Effect.fn("SessionHistory.entriesForRunner")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  baselineSeq: number,
  knownCompaction?: CompactionRow | null,
) {
  return yield* projectedEntries(db, sessionID, baselineSeq, knownCompaction)
})
