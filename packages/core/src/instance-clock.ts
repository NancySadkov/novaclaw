export * as InstanceClock from "./instance-clock"

import { eq } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "./database/database"
import { InstanceClockTable } from "./instance-clock.sql"

type Db = Database.Interface["db"]

const ROW = 1

let allowed = false

export const allow = (): void => {
  allowed = true
}

export const isAllowed = (): boolean => allowed

export const offset = (db: Db): Effect.Effect<number> =>
  db
    .select({ offsetMs: InstanceClockTable.offset_ms })
    .from(InstanceClockTable)
    .where(eq(InstanceClockTable.id, ROW))
    .get()
    .pipe(
      Effect.map((row) => row?.offsetMs ?? 0),
      Effect.orElseSucceed(() => 0),
    )

export const set = (db: Db, at: number | undefined): Effect.Effect<void> =>
  (at === undefined
    ? db.delete(InstanceClockTable).where(eq(InstanceClockTable.id, ROW)).run()
    : db
        .insert(InstanceClockTable)
        .values({ id: ROW, offset_ms: Math.round(at - Date.now()) })
        .onConflictDoUpdate({ target: InstanceClockTable.id, set: { offset_ms: Math.round(at - Date.now()) } })
        .run()
  ).pipe(Effect.asVoid, Effect.orDie)

export const clockOf = (offsetMs: number): (() => number) => () => Date.now() + offsetMs

export const now = (db: Db): Effect.Effect<number> => offset(db).pipe(Effect.map((offsetMs) => Date.now() + offsetMs))
