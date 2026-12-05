export * as Restraint from "./restraint"

import { eq } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { SessionRestraintTable } from "./restraint.sql"
import type { Touch } from "./touch"

type Db = Database.Interface["db"]

export type Action = Touch.Action

export interface State {
  readonly held: boolean
  readonly muted: boolean
}

export const FREE: State = { held: false, muted: false }

export const after = (state: State, action: Action): State => {
  if (action === "hold") return { ...state, held: true }
  if (action === "release") return { ...state, held: false }
  if (action === "mute") return { ...state, muted: true }
  return { ...state, muted: false }
}

export const of = (db: Db, sessionID: string): Effect.Effect<State> =>
  db
    .select()
    .from(SessionRestraintTable)
    .where(eq(SessionRestraintTable.session_id, sessionID))
    .get()
    .pipe(
      Effect.map((row) => (row === undefined ? FREE : { held: row.held, muted: row.muted })),
      Effect.orElseSucceed(() => FREE),
    )

export const apply = (db: Db, sessionID: string, action: Action, now = Date.now()): Effect.Effect<State> =>
  Effect.gen(function* () {
    const next = after(yield* of(db, sessionID), action)
    yield* db
      .insert(SessionRestraintTable)
      .values({ session_id: sessionID, ...next, updated_at: now })
      .onConflictDoUpdate({ target: SessionRestraintTable.session_id, set: { ...next, updated_at: now } })
      .run()
      .pipe(Effect.orDie)
    return next
  })

export const forget = (db: Db, sessionID: string): Effect.Effect<void> =>
  db.delete(SessionRestraintTable).where(eq(SessionRestraintTable.session_id, sessionID)).run().pipe(Effect.ignore)

export const FREE_WHILE_HELD: ReadonlySet<string> = new Set([
  "colleague",
  "messenger",
  "community",
  "exit",
  "memo_set",
  "memo_clear",
  "todowrite",
  "schedule",
  "nudge",
  "tool_search",
  "tool_manual",
])

export const PUSHES_TO_ACT: ReadonlySet<string> = new Set(["announced-tool"])

export const ACTING_VISCERALS: ReadonlySet<string> = new Set(["act"])

export const allowedWhileHeld = (tool: string, input: unknown): boolean => {
  if (tool !== "tool_call") return FREE_WHILE_HELD.has(tool)
  const inner = typeof input === "object" && input !== null ? (input as Record<string, unknown>)["name"] : undefined
  return typeof inner === "string" && FREE_WHILE_HELD.has(inner)
}

export const heldRefusal = (tool: string): string =>
  `You are held in place, so ${tool} did not run. While held you can talk, think, remember, recall and schedule, ` +
  `but nothing that acts: no shell, no files, no computer, no web. Nothing is lost; say what you would do, ` +
  `or keep it for when you are released.`

export const meaning = (action: Action): string => {
  if (action === "hold")
    return "You are held in place: you can still talk, think, remember, recall and schedule, but you cannot act (no shell, files, computer or web) until you are released."
  if (action === "release") return "You are free to act again."
  if (action === "mute")
    return "You are muted: nothing you say reaches anyone until you are unmuted, but you can still think, use every tool and read what arrives."
  return "You can speak again."
}

export const silenced = (operator: string): string =>
  `*I start to answer, but ${operator}'s finger is still on my lips: nothing I say aloud reaches anyone until I am unmuted. I can still think and use my tools.*`
