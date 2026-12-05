import { Effect } from "effect"
import { Log } from "@novaclaw/schema/log"
import type { Database } from "../database/database"
import { Senses } from "../visceral/senses"
import { ringOf } from "./book"
import * as ReminderStore from "./store"

type Db = Database.Interface["db"]

export const RING_INTERVAL_MS = 1_000

export interface Ringing {
  readonly db: Db
  readonly now: number
  readonly viscerals: (agent: string) => Effect.Effect<boolean>
  readonly sessionFor: (reminder: ReminderStore.Reminder) => Effect.Effect<string | undefined>
  readonly wake: (sessionID: string) => Effect.Effect<void>
}

export const ring = (input: Ringing): Effect.Effect<number> =>
  Effect.gen(function* () {
    const due = yield* ReminderStore.due(input.db, input.now)
    let rung = 0
    for (const reminder of due) {
      const sessionID = yield* input.sessionFor(reminder)
      const viscerals = yield* input.viscerals(reminder.agent)
      yield* ReminderStore.rang(input.db, reminder, input.now)
      if (sessionID === undefined || !viscerals) {
        yield* Log.event("session.reminder.unheard", {
          "agent.id": reminder.agent,
          "reminder.number": reminder.id,
        })
        continue
      }
      yield* Senses.feel(input.db, sessionID, { source: Senses.KEPT_SOURCE, text: ringOf(reminder, input.now) })
      yield* Log.event("session.reminder.rang", {
        "session.id": sessionID,
        "reminder.number": reminder.id,
      })
      yield* input.wake(sessionID)
      rung++
    }
    return rung
  })
