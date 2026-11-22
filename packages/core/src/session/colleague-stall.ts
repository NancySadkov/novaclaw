import { and, eq, gte, isNull, like, sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import type { EventV2 } from "../event"
import { AgentConfigStore } from "../agent-config-store"
import { AgentConfigTable } from "../agent-config/sql"
import { SessionInput } from "./input"
import { resolveSessionMode } from "./mode"
import { SessionMessage } from "./message"
import { NOTICE_PREFIX } from "./notice"
import type { SessionSchema } from "./schema"
import { SessionInputTable, SessionTable } from "./sql"

export * as ColleagueStall from "./colleague-stall"


export interface Landed {
  readonly sessionID: string
  readonly from: string
  readonly at: number
  readonly announce?: boolean | undefined
}

export interface Stalled {
  readonly asker: string
  readonly colleague: string
  readonly askedAt: number
}

export const AFTER_MS = 30 * 60_000

export { NOTICE_PREFIX, isNotice } from "./notice"

export const noticeID = (input: Stalled): string => `${NOTICE_PREFIX}${input.asker}_${input.colleague}`

export const clearPending = (db: Database.Interface["db"], sessionID: SessionSchema.ID): Effect.Effect<number> =>
  Effect.gen(function* () {
    const doomed = yield* db
      .select({ id: SessionInputTable.id })
      .from(SessionInputTable)
      .where(
        and(
          eq(SessionInputTable.session_id, sessionID),
          isNull(SessionInputTable.promoted_seq),
          like(SessionInputTable.id, `${NOTICE_PREFIX}%`),
        ),
      )
      .all()
      .pipe(Effect.orDie)
    for (const row of doomed)
      yield* db.delete(SessionInputTable).where(eq(SessionInputTable.id, row.id)).run().pipe(Effect.orDie)
    return doomed.length
  })

export const stalled = (input: {
  readonly landed: ReadonlyArray<Landed>
  readonly agentOf: Readonly<Record<string, string>>
  readonly chatOf: Readonly<Record<string, string>>
  readonly chatBornAt: Readonly<Record<string, number>>
  readonly now: number
  readonly after?: number
}): Stalled[] => {
  const after = input.after ?? AFTER_MS
  const out = new Map<string, Stalled>()
  const bySession = new Map<string, Landed[]>()
  for (const row of input.landed) {
    const list = bySession.get(row.sessionID)
    if (list === undefined) bySession.set(row.sessionID, [row])
    else list.push(row)
  }
  for (const list of bySession.values()) list.sort((left, right) => left.at - right.at)
  for (const ask of input.landed) {
    if (ask.announce === true) continue
    const colleague = input.agentOf[ask.sessionID]
    if (colleague === undefined || colleague === ask.from) continue
    if (input.now - ask.at <= after) continue
    const askerChat = input.chatOf[ask.from]
    if (askerChat === undefined) continue
    if (ask.at < (input.chatBornAt[ask.from] ?? 0)) continue
    const inAskersChat = bySession.get(askerChat) ?? []
    let priorInSendersChat: Landed | undefined
    for (const row of inAskersChat) {
      if (row.at >= ask.at) break
      priorInSendersChat = row
    }
    if (priorInSendersChat?.from === colleague) continue
    const answered = inAskersChat.some((reply) => reply.from === colleague && reply.at > ask.at)
    if (answered) continue
    const key = `${ask.from}\u0000${colleague}`
    const existing = out.get(key)
    if (existing === undefined || ask.at < existing.askedAt)
      out.set(key, { asker: ask.from, colleague, askedAt: ask.at })
  }
  return [...out.values()]
}

export const notice = (input: Stalled & { readonly minutes: number }): string =>
  `The message to ${input.colleague} you sent ${input.minutes} minutes ago is still unanswered. ` +
  `If you promised this answer to someone, report back, then ask again, do it yourself, or tell ` +
  `your superior it is outstanding.`

export const LOOKBACK_MS = 24 * 60 * 60_000

export const sweep = (db: Database.Interface["db"], events: EventV2.Interface, now: number): Effect.Effect<number> =>
  Effect.gen(function* () {
    const sessions = yield* db
      .select({ id: SessionTable.id, agent: SessionTable.agent, born: SessionTable.time_created })
      .from(SessionTable)
      .where(isNull(SessionTable.time_archived))
      .all()
      .pipe(Effect.orDie)
    const agentOf: Record<string, string> = {}
    const chatOf: Record<string, string> = {}
    const chatBornAt: Record<string, number> = {}
    for (const row of sessions) {
      if (!row.agent || (yield* resolveSessionMode(db, row.id)) !== "agent") continue
      agentOf[row.id] = row.agent
      chatOf[row.agent] ??= row.id
      chatBornAt[row.agent] ??= row.born
    }

    const rows = yield* db
      .select({
        session: SessionInputTable.session_id,
        at: SessionInputTable.time_created,
        from: sql<string | null>`json_extract(${SessionInputTable.prompt}, '$.origin.label')`,
        announce: sql<number | null>`json_extract(${SessionInputTable.prompt}, '$.origin.announce')`,
      })
      .from(SessionInputTable)
      .where(
        and(
          gte(SessionInputTable.time_created, now - LOOKBACK_MS),
          sql`json_extract(${SessionInputTable.prompt}, '$.origin.via') = 'agent'`,
          sql`json_extract(${SessionInputTable.prompt}, '$.origin.relation') = 'peer'`,
        ),
      )
      .all()
      .pipe(Effect.orDie)

    const landed: Landed[] = []
    for (const row of rows) {
      if (typeof row.from !== "string" || row.from === "") continue
      landed.push({
        sessionID: String(row.session),
        from: row.from,
        at: Number(row.at),
        announce: row.announce === 1,
      })
    }

    let told = 0
    const stalls = stalled({ landed, agentOf, chatOf, chatBornAt, now })
    const colleagueName = (agentID: string) =>
      db
        .select({ layers: AgentConfigTable.layers })
        .from(AgentConfigTable)
        .where(eq(AgentConfigTable.name, agentID))
        .get()
        .pipe(
          Effect.orDie,
          Effect.map((row) => AgentConfigStore.fold(row?.layers ?? [])?.name?.trim() || agentID),
        )

    for (const stall of stalls) {
      const chat = chatOf[stall.asker]
      if (chat === undefined) continue
      const configured = yield* db
        .select({ layers: AgentConfigTable.layers })
        .from(AgentConfigTable)
        .where(eq(AgentConfigTable.name, stall.asker))
        .get()
        .pipe(Effect.orDie)
      if (AgentConfigStore.fold(configured?.layers ?? [])?.unansweredMessageNudges === false) continue
      const id = SessionMessage.ID.make(noticeID(stall))
      const already = yield* db
        .select({ id: SessionInputTable.id })
        .from(SessionInputTable)
        .where(eq(SessionInputTable.id, id))
        .get()
        .pipe(Effect.orDie)
      if (already !== undefined) continue
      const written = yield* SessionInput.admit(db, events, {
        id,
        sessionID: chat as SessionSchema.ID,
        prompt: {
          text: notice({
            ...stall,
            colleague: yield* colleagueName(stall.colleague),
            minutes: Math.round((now - stall.askedAt) / 60_000),
          }),
          files: [],
          agents: [],
          origin: undefined,
        },
        delivery: "queue",
      }).pipe(
        Effect.map((admitted) => admitted !== undefined),
        Effect.orElseSucceed(() => false),
      )
      if (written) told += 1
    }
    return told
  }).pipe(Effect.orElseSucceed(() => 0))
