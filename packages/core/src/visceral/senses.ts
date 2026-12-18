export * as Senses from "./senses"

import { and, asc, eq, gte, like, lte, ne, notLike, or } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { SessionSenseTable } from "./senses.sql"
import { OwnVoice } from "./own-voice"

type Db = Database.Interface["db"]

export interface Sensation {
  readonly source: string
  readonly text: string
  readonly at: number
}

export const MAX_FELT = 8
export const KEPT_SOURCE = "reminder"
export const NUDGE_PREFIX = "nudge:"
export const MAX_WHOLE_CHARS = 4_000

export const kept = (source: string): boolean => source === KEPT_SOURCE || source.startsWith(NUDGE_PREFIX)
export const FRESH_MS = 120_000
export const MAX_TEXT_CHARS = 400
export const POLL_MS = 250

export const worded = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_CHARS)

const keptText = (text: string): string => text.trim().slice(0, MAX_WHOLE_CHARS)

export const feel = (
  db: Db,
  sessionID: string,
  sensation: { readonly source: string; readonly text: string; readonly replaces?: boolean },
  now = Date.now(),
): Effect.Effect<boolean> => {
  const text = kept(sensation.source) && sensation.source !== KEPT_SOURCE ? keptText(sensation.text) : worded(sensation.text)
  if (text === "") return Effect.succeed(false)
  const insert = db
    .insert(SessionSenseTable)
    .values({ session_id: sessionID, source: sensation.source, text, at: now })
    .run()
  const replaced =
    sensation.replaces === true
      ? db
          .delete(SessionSenseTable)
          .where(and(eq(SessionSenseTable.session_id, sessionID), eq(SessionSenseTable.source, sensation.source)))
          .run()
          .pipe(Effect.andThen(insert))
      : insert
  return replaced.pipe(Effect.as(true), Effect.orDie)
}

const fromOutside = OwnVoice.SOURCES.flatMap((prefix) => [
  ne(SessionSenseTable.source, prefix),
  notLike(SessionSenseTable.source, `${prefix}:%`),
])

const anyWaiting = (db: Db, sessionID: string, now: number, outsideOnly: boolean): Effect.Effect<boolean> =>
  db
    .select({ id: SessionSenseTable.id })
    .from(SessionSenseTable)
    .where(
      and(
        eq(SessionSenseTable.session_id, sessionID),
        or(
          gte(SessionSenseTable.at, now - FRESH_MS),
          eq(SessionSenseTable.source, KEPT_SOURCE),
          like(SessionSenseTable.source, `${NUDGE_PREFIX}%`),
        ),
        ...(outsideOnly ? fromOutside : []),
      ),
    )
    .limit(1)
    .get()
    .pipe(
      Effect.map((row) => row !== undefined),
      Effect.orElseSucceed(() => false),
    )

export const pending = (db: Db, sessionID: string, now = Date.now()): Effect.Effect<boolean> =>
  anyWaiting(db, sessionID, now, false)

export const wakes = (db: Db, sessionID: string, now = Date.now()): Effect.Effect<boolean> =>
  anyWaiting(db, sessionID, now, true)

export const waiting = (db: Db, sessionID: string, source: string): Effect.Effect<boolean> =>
  db
    .select({ id: SessionSenseTable.id })
    .from(SessionSenseTable)
    .where(and(eq(SessionSenseTable.session_id, sessionID), eq(SessionSenseTable.source, source)))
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
    const fresh = rows.filter((row) => !kept(row.source) && now - row.at <= FRESH_MS).slice(-MAX_FELT)
    return rows
      .filter((row) => kept(row.source) || fresh.includes(row))
      .map((row) => ({ source: row.source, text: row.text, at: row.at }))
  }).pipe(Effect.orElseSucceed((): readonly Sensation[] => []))

export const forget = (db: Db, sessionID: string): Effect.Effect<void> =>
  db.delete(SessionSenseTable).where(eq(SessionSenseTable.session_id, sessionID)).run().pipe(Effect.ignore)

export interface Inbox {
  readonly sensed: () => boolean
  readonly notice: Effect.Effect<void>
  readonly feel: Effect.Effect<readonly Sensation[]>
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
      return take(db, sessionID, clock())
    }),
  }
}
