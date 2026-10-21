import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionRunnerModel } from "@novaclaw/core/session/runner/model"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"


const NOTICE = "⚠️ This turn couldn't run"

describe("SessionRunnerLLM — pre-turn failures are spoken in the chat", () => {
  test("an unresolvable model publishes a Synthetic notice instead of failing silently", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("never", "unreachable")] })
    harness.controls.modelResolveFailure = new SessionRunnerModel.ModelUnavailableError({
      providerID: ProviderV2.ID.make("harness"),
      modelID: ModelV2.ID.make("gone"),
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Answer me" }),
          resume: false,
        })
        yield* session.resume(HARNESS_SESSION).pipe(Effect.ignore)
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a pre-turn failure is spoken",
    )

    expect(harness.requests, "the provider is never reached when assembly fails").toHaveLength(0)
    const spoken = JSON.stringify(context)
    expect(spoken, "the user must be told the turn could not run").toContain(NOTICE)
    expect(spoken).toContain("gone")
    expect(spoken).not.toContain("harness/")
  }, 60_000)

  test("a healthy first turn publishes no such notice (control)", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("ok", "Here is your answer.")] })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Answer me" }),
          resume: false,
        })
        yield* resumeUntil("Here is your answer.")
        return yield* session.context(HARNESS_SESSION)
      }),
      "control — a healthy turn is silent",
    )

    expect(harness.requests).toHaveLength(1)
    expect(JSON.stringify(context)).not.toContain(NOTICE)
  }, 60_000)
})
