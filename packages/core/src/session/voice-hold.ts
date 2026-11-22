export * as VoiceHold from "./voice-hold"

import { eq } from "drizzle-orm"
import { Duration, Effect } from "effect"
import type { Database } from "../database/database"
import { SessionVoiceHoldTable } from "./voice-hold.sql"

type Db = Database.Interface["db"]

export const MAX_HOLD_MS = 5_000
export const MAX_WAIT_MS = 120_000
const POLL_MS = 250

export const hold = (db: Db, sessionID: string, ms: number, now = Date.now()) => {
  const until = now + Math.max(0, Math.min(ms, MAX_HOLD_MS))
  if (ms <= 0) return release(db, sessionID)
  return db
    .insert(SessionVoiceHoldTable)
    .values({ session_id: sessionID, until })
    .onConflictDoUpdate({ target: SessionVoiceHoldTable.session_id, set: { until } })
    .run()
    .pipe(Effect.orDie, Effect.asVoid)
}

export const release = (db: Db, sessionID: string) =>
  db.delete(SessionVoiceHoldTable).where(eq(SessionVoiceHoldTable.session_id, sessionID)).run().pipe(Effect.orDie, Effect.asVoid)

export const heldUntil = (db: Db, sessionID: string) =>
  db
    .select({ until: SessionVoiceHoldTable.until })
    .from(SessionVoiceHoldTable)
    .where(eq(SessionVoiceHoldTable.session_id, sessionID))
    .get()
    .pipe(
      Effect.map((row): number | undefined => row?.until),
      Effect.orElseSucceed((): number | undefined => undefined),
    )

export const waitForVoice = Effect.fn("VoiceHold.waitForVoice")(function* (
  db: Db,
  sessionID: string,
  interrupted: Effect.Effect<boolean>,
) {
  const started = Date.now()
  while (Date.now() - started < MAX_WAIT_MS) {
    const until = yield* heldUntil(db, sessionID)
    if (until === undefined || until <= Date.now()) break
    if (yield* interrupted) break
    yield* Effect.sleep(Duration.millis(POLL_MS))
  }
  return Date.now() - started
})
