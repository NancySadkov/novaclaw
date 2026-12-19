import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { SessionOwnedRows } from "@novaclaw/core/session/owned-rows"
import { Restraint } from "@novaclaw/core/visceral/restraint"
import { Senses } from "@novaclaw/core/visceral/senses"
import { testEffect } from "./lib/effect"

const it = testEffect(Database.layerFromPath(":memory:"))

describe("what a chat owns goes with it", () => {
  it.effect("every table keyed by the chat is forgotten with it, except a messenger link the user set up", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const owned = yield* SessionOwnedRows.tables(db)
      for (const table of [
        "session_restraint",
        "session_sense",
        "session_affect",
        "session_nudge_delivery",
        "session_voice_hold",
        "session_compaction_request",
        "agent_reminder",
        "session_message",
      ])
        expect(owned).toContain(table)
      expect(owned).not.toContain("messenger_binding")
    }),
  )

  it.effect("a held, touched chat that is cleared comes back free, with nothing waiting to be felt", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* Restraint.apply(db, "ses_elara", "hold", 1)
      yield* Restraint.apply(db, "ses_other", "hold", 1)
      yield* Senses.feel(db, "ses_elara", { source: "touch", text: "Nancy released you" }, 2)
      expect((yield* Restraint.of(db, "ses_elara")).held).toBe(true)
      yield* SessionOwnedRows.forget(db, "ses_elara")
      expect(yield* Restraint.of(db, "ses_elara")).toEqual(Restraint.FREE)
      expect(yield* Senses.wakes(db, "ses_elara", 2)).toBe(false)
      expect((yield* Restraint.of(db, "ses_other")).held).toBe(true)
    }),
  )
})
