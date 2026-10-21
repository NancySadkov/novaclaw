import { describe, expect, test } from "bun:test"
import { Cause, DateTime, Effect, Exit } from "effect"
import { eq } from "drizzle-orm"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionEvent } from "@novaclaw/core/session/event"
import { SessionInput } from "@novaclaw/core/session/input"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionContextEpochTable } from "@novaclaw/core/session/sql"
import { HARNESS_SESSION, completeTurn, drive, exitTurn, makeRunnerHarness } from "./fixture/runner-harness"


describe("SessionRunnerLLM — a session that moves", () => {
  test("interrupts a source Location runner after a Session moves", async () => {
    const harness = makeRunnerHarness({
      withExitTool: true,
      turns: [completeTurn("t1", "One"), exitTurn("done")],
      utilityTurns: [completeTurn("audit", "YES")],
    })

    const { epoch, exit, pending } = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const events = yield* EventV2.Service
        const { db } = yield* Database.Service

        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "First" }), resume: false })
        yield* session.resume(HARNESS_SESSION)
        harness.requests.length = 0

        yield* events.publish(SessionEvent.Moved, {
          sessionID: HARNESS_SESSION,
          timestamp: DateTime.makeUnsafe(1),
          location: Location.Ref.make({ directory: AbsolutePath.make("/moved") }),
        })
        const epoch = yield* db
          .select()
          .from(SessionContextEpochTable)
          .where(eq(SessionContextEpochTable.session_id, HARNESS_SESSION))
          .get()

        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Second" }),
          delivery: "steer",
          resume: false,
        })
        const exit = yield* session.resume(HARNESS_SESSION).pipe(Effect.exit)

        return { epoch, exit, pending: yield* SessionInput.hasPending(db, HARNESS_SESSION, "steer") }
      }),
      "claim — a moved session stops its source runner",
    )

    expect(epoch, "the durable context epoch does not survive the move").toBeUndefined()
    expect(Exit.isFailure(exit), "the source runner stops").toBe(true)
    if (Exit.isFailure(exit))
      expect(
        Cause.hasInterruptsOnly(exit.cause),
        "INTERRUPTED — a move is not a malfunction, and reporting it as one would be ruling 2 backwards",
      ).toBe(true)
    expect(harness.requests, "the second prompt never reaches the provider from here").toHaveLength(0)
    expect(pending, "the user's prompt is still pending for the destination to pick up").toBe(true)
  })
})
