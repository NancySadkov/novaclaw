import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { EventV2 } from "@novaclaw/core/event"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionEvent } from "@novaclaw/core/session/event"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeUntil, userTexts } from "./fixture/runner-harness"


describe("SessionRunnerLLM — input promotion", () => {
  test("retries inbox input after prompt projection rolls back", async () => {
    const defect = new Error("fail after prompt promotion")
    let fail = true
    const harness = makeRunnerHarness({ turns: [completeTurn("t1", "Recovered")] })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const events = yield* EventV2.Service
        yield* events.project(SessionEvent.Prompted, () => (fail ? Effect.die(defect) : Effect.void))
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Recover promoted input" }),
          resume: false,
        })

        expect(
          yield* session.resume(HARNESS_SESSION).pipe(Effect.catchDefect(Effect.succeed)),
          "the defect reaches the caller rather than being absorbed",
        ).toBe(defect)

        fail = false
        harness.requests.length = 0
        yield* (yield* SessionExecution.Service).wake(HARNESS_SESSION)
        while (harness.requests.length === 0) yield* Effect.yieldNow
      }),
      "claim — a rolled-back promotion leaves the input to retry",
    )

    expect(
      userTexts(harness.requests[0]!),
      "the same prompt, recovered from the inbox — not lost with the transaction",
    ).toEqual(["Recover promoted input"])
  })

  test("does not strand a committed promotion when a post-commit listener defects", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("t1", "Ran anyway")] })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const events = yield* EventV2.Service
        yield* events.listen((event) =>
          event.type === SessionEvent.Prompted.type ? Effect.die("fail after prompt promotion commits") : Effect.void,
        )
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Run committed promotion" }),
          resume: false,
        })

        harness.requests.length = 0
        yield* resumeUntil("Ran anyway")
      }),
      "claim — a committed promotion is not stranded by a listener",
    )

    expect(harness.requests, "the turn runs — a listener cannot veto a committed prompt").toHaveLength(1)
    expect(userTexts(harness.requests[0]!)).toEqual(["Run committed promotion"])
  })
})
