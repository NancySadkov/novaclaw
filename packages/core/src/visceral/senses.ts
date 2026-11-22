export * as Senses from "./senses"

import { and, asc, eq, gte, lte } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { SessionSenseTable } from "./senses.sql"

type Db = Database.Interface["db"]

export interface Sensation {
  readonly source: string
  readonly text: string
  readonly at: number
}

export const MAX_FELT = 8
export const FRESH_MS = 120_000
export const MAX_TEXT_CHARS = 400
export const POLL_MS = 250

export const worded = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_CHARS)

export const feel = (
  db: Db,
  sessionID: string,
  sensation: { readonly source: string; readonly text: string },
  now = Date.now(),
): Effect.Effect<boolean> => {
  const text = worded(sensation.text)
  if (text === "") return Effect.succeed(false)
  return db
    .insert(SessionSenseTable)
    .values({ session_id: sessionID, source: sensation.source, text, at: now })
    .run()
    .pipe(Effect.as(true), Effect.orDie)
}

export const pending = (db: Db, sessionID: string, now = Date.now()): Effect.Effect<boolean> =>
  db
    .select({ id: SessionSenseTable.id })
    .from(SessionSenseTable)
    .where(and(eq(SessionSenseTable.session_id, sessionID), gte(SessionSenseTable.at, now - FRESH_MS)))
    .limit(1)
    .get()
    .pipe(
      Effect.map((row) => row !== undefined),
      Effect.orElseSucceed(() => false),
    )

export const take = (db: Db, sessionID: string, now = Date.now()): Effect.Effect<readonly Sensation[]> =>
  Effect.gen(function* () {
    const rows = yield* db
      .select()
      .from(SessionSenseTable)
      .where(eq(SessionSenseTable.session_id, sessionID))
      .orderBy(asc(SessionSenseTable.id))
      .all()
    if (rows.length === 0) return []
    const last = rows.at(-1)!.id
    yield* db
      .delete(SessionSenseTable)
      .where(and(eq(SessionSenseTable.session_id, sessionID), lte(SessionSenseTable.id, last)))
      .run()
    return rows
      .filter((row) => now - row.at <= FRESH_MS)
      .slice(-MAX_FELT)
      .map((row) => ({ source: row.source, text: row.text, at: row.at }))
  }).pipe(Effect.orElseSucceed((): readonly Sensation[] => []))

export const forget = (db: Db, sessionID: string): Effect.Effect<void> =>
  db.delete(SessionSenseTable).where(eq(SessionSenseTable.session_id, sessionID)).run().pipe(Effect.ignore)

export interface Inbox {
  readonly sensed: () => boolean
  readonly notice: Effect.Effect<void>
  readonly feel: Effect.Effect<readonly string[]>
}

export const inbox = (db: Db, sessionID: string, clock: () => number = Date.now): Inbox => {
  let waiting = false
  let lastLooked = Number.NEGATIVE_INFINITY
  return {
    sensed: () => waiting,
    notice: Effect.suspend(() => {
      const now = clock()
      if (waiting || now - lastLooked < POLL_MS) return Effect.void
      lastLooked = now
      return pending(db, sessionID, now).pipe(
        Effect.map((found) => {
          waiting = found
        }),
      )
    }),
    feel: Effect.suspend(() => {
      waiting = false
      return take(db, sessionID, clock()).pipe(Effect.map((felt) => felt.map((sensation) => sensation.text)))
    }),
  }
}
