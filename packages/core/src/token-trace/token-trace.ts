export * as TokenTrace from "./token-trace"

import { and, asc, eq, gt, inArray, max } from "drizzle-orm"
import { Effect } from "effect"
import { LLMEvent, TokenScores } from "@novaclaw/llm"
import type { Database } from "../database/database"
import { SessionTokenTraceTable } from "./token-trace.sql"

type Db = Database.Interface["db"]

export const CHANNELS = ["reason", "you", "other", "read"] as const
export const WRITTEN: ReadonlyArray<(typeof CHANNELS)[number]> = ["reason", "you", "other"]
export type Channel = (typeof CHANNELS)[number]

export type Scores = TokenScores.Scores

export interface Entry {
  readonly id: number
  readonly messageID: string
  readonly channel: Channel
  readonly scores: Scores
}

export interface Collector {
  readonly observe: (event: LLMEvent) => void
  readonly drain: () => ReadonlyArray<{ readonly channel: Channel; readonly scores: Scores }>
  readonly generatedTokens: () => number
  readonly readThrough: () => number
}

export const unread = (
  scores: Scores,
  promptTokens: number | undefined,
  readThrough: number,
): { readonly scores: Scores | undefined; readonly readThrough: number } => {
  if (promptTokens === undefined || promptTokens < scores.token.length) return { scores, readThrough }
  if (promptTokens < readThrough) return { scores, readThrough: promptTokens }
  const seen = Math.max(0, readThrough - (promptTokens - scores.token.length))
  if (seen === 0) return { scores, readThrough: promptTokens }
  if (seen >= scores.token.length) return { scores: undefined, readThrough: promptTokens }
  return { scores: { token: scores.token.slice(seen), logprob: scores.logprob.slice(seen) }, readThrough: promptTokens }
}

export const collector = (alreadyReadThrough = 0): Collector => {
  const held = new Map<Channel, Scores>()
  let generated = 0
  let readThrough = alreadyReadThrough
  const add = (channel: Channel, scores: Scores | undefined) => {
    if (scores === undefined) return
    if (WRITTEN.includes(channel)) generated += scores.token.length
    held.set(channel, TokenScores.joined(held.get(channel), scores))
  }
  return {
    observe: (event) => {
      if (LLMEvent.is.reasoningDelta(event)) add("reason", TokenScores.read(event.providerMetadata))
      else if (LLMEvent.is.textDelta(event)) add("you", TokenScores.read(event.providerMetadata))
      else if (LLMEvent.is.stepFinish(event)) {
        add("other", TokenScores.read(event.providerMetadata))
        const context = TokenScores.readContext(event.providerMetadata)
        if (context === undefined) return
        const fresh = unread(context, event.usage?.inputTokens, readThrough)
        readThrough = fresh.readThrough
        add("read", fresh.scores)
      }
    },
    drain: () => {
      const drained = CHANNELS.flatMap((channel) => {
        const scores = held.get(channel)
        return scores === undefined ? [] : [{ channel, scores }]
      })
      held.clear()
      return drained
    },
    generatedTokens: () => generated,
    readThrough: () => readThrough,
  }
}

export const record = (
  db: Db,
  input: {
    readonly sessionID: string
    readonly messageID: string
    readonly channel: Channel
    readonly scores: Scores
  },
  now = Date.now(),
): Effect.Effect<void> =>
  input.scores.token.length === 0
    ? Effect.void
    : db
        .insert(SessionTokenTraceTable)
        .values({
          session_id: input.sessionID,
          message_id: input.messageID,
          channel: input.channel,
          scores: input.scores,
          at: now,
        })
        .run()
        .pipe(Effect.asVoid, Effect.orDie)

const entryOf = (row: typeof SessionTokenTraceTable.$inferSelect): Entry => ({
  id: row.id,
  messageID: row.message_id,
  channel: (CHANNELS as readonly string[]).includes(row.channel) ? (row.channel as Channel) : "other",
  scores: row.scores as Scores,
})

export const latest = (db: Db, sessionID: string): Effect.Effect<number> =>
  db
    .select({ id: max(SessionTokenTraceTable.id) })
    .from(SessionTokenTraceTable)
    .where(eq(SessionTokenTraceTable.session_id, sessionID))
    .get()
    .pipe(
      Effect.map((row) => row?.id ?? 0),
      Effect.orDie,
    )

export const since = (db: Db, sessionID: string, after: number): Effect.Effect<readonly Entry[]> =>
  db
    .select()
    .from(SessionTokenTraceTable)
    .where(and(eq(SessionTokenTraceTable.session_id, sessionID), gt(SessionTokenTraceTable.id, after)))
    .orderBy(asc(SessionTokenTraceTable.id))
    .all()
    .pipe(
      Effect.map((rows) => rows.map(entryOf)),
      Effect.orDie,
    )

export const written = (db: Db, sessionID: string): Effect.Effect<readonly Entry[]> =>
  db
    .select()
    .from(SessionTokenTraceTable)
    .where(and(eq(SessionTokenTraceTable.session_id, sessionID), inArray(SessionTokenTraceTable.channel, [...WRITTEN])))
    .orderBy(asc(SessionTokenTraceTable.id))
    .all()
    .pipe(
      Effect.map((rows) => rows.map(entryOf)),
      Effect.orDie,
    )

const MESSAGE_BATCH = 400

export const forMessages = (db: Db, messageIDs: readonly string[]): Effect.Effect<readonly Entry[]> =>
  Effect.gen(function* () {
    const entries: Entry[] = []
    for (let start = 0; start < messageIDs.length; start += MESSAGE_BATCH) {
      const rows = yield* db
        .select()
        .from(SessionTokenTraceTable)
        .where(inArray(SessionTokenTraceTable.message_id, messageIDs.slice(start, start + MESSAGE_BATCH)))
        .orderBy(asc(SessionTokenTraceTable.id))
        .all()
        .pipe(Effect.orDie)
      entries.push(...rows.map(entryOf))
    }
    return entries
  })

export const forget = (db: Db, sessionID: string): Effect.Effect<void> =>
  db.delete(SessionTokenTraceTable).where(eq(SessionTokenTraceTable.session_id, sessionID)).run().pipe(Effect.asVoid, Effect.orDie)

export const byChannel = (entries: readonly Entry[], messageID: string, channel: Channel): Scores | undefined =>
  entries
    .filter((entry) => entry.messageID === messageID && entry.channel === channel)
    .reduce<Scores | undefined>((joined, entry) => TokenScores.joined(joined, entry.scores), undefined)
