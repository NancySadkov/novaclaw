import { describe, expect, test, beforeEach } from "bun:test"
import { Effect, Fiber } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { SessionV2 } from "@novaclaw/core/session"
import { ModelHealth } from "@novaclaw/core/session/runner/model-health"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"


const HARNESS_MODEL = { providerID: "harness", id: "harness-model" }

describe("SessionRunnerLLM — model health bookkeeping", () => {
  beforeEach(() => ModelHealth.reset())

  test("a turn that fails on the provider is recorded against the model that ran it", async () => {
    const harness = makeRunnerHarness({
      turns: [[LLMEvent.stepStart({ index: 0 }), LLMEvent.providerError({ message: "Provider unavailable" })]],
    })
    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Fail once" }),
          resume: false,
        })
        const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.ignore, Effect.forkChild)
        while (ModelHealth.failures(HARNESS_MODEL, Date.now()) === 0) yield* Effect.yieldNow
        yield* session.interrupt(HARNESS_SESSION)
        yield* Fiber.await(run)
      }),
      "model health — a failed turn reaches ModelHealth",
    )
    expect(ModelHealth.failures(HARNESS_MODEL, Date.now())).toBeGreaterThan(0)
  })

  test("a turn that ANSWERS clears the model's failure record", async () => {
    ModelHealth.failed(HARNESS_MODEL, Date.now())
    const harness = makeRunnerHarness({ turns: [completeTurn("call_1", "Answered")] })
    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Answer me" }),
          resume: false,
        })
        yield* resumeUntil("Answered")
      }),
      "model health — a working turn reaches ModelHealth",
    )
    expect(ModelHealth.failures(HARNESS_MODEL, Date.now())).toBe(0)
  })
})
