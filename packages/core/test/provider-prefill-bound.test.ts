import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import type { LLMEvent, LLMError } from "@novaclaw/llm"
import { ConfigProviderConnection } from "@novaclaw/core/config/provider-connection"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, drive, makeRunnerHarness } from "./fixture/runner-harness"

describe("an attempt that never begins replying is retried on its own model", () => {
  test(
    "the drain fails it, and the transcript says prompt processing never finished",
    async () => {
      const harness = makeRunnerHarness({
        turns: [Stream.never as Stream.Stream<LLMEvent, LLMError>],
        providerConnection: new ConfigProviderConnection.Info({ prefill_timeout_ms: 10_000 }),
      })

      const context = await drive(
        harness,
        Effect.gen(function* () {
          const session = yield* SessionV2.Service
          yield* session.prompt({
            sessionID: HARNESS_SESSION,
            prompt: Prompt.make({ text: "Say hello" }),
            resume: false,
          })
          yield* session.resume(HARNESS_SESSION).pipe(Effect.catchCause(() => Effect.void))
          return yield* session.context(HARNESS_SESSION)
        }),
        "prefill bound",
      )

      const last = context.at(-1) as Record<string, unknown>
      expect(last).toMatchObject({ type: "assistant", finish: "error" })
      const error = last.error as Record<string, unknown>
      expect(String(error.message)).toContain("had not started replying")
      expect(String(error.message)).toContain("keeps this turn on THIS model")
      expect(error).toMatchObject({ _tag: "Transport", retryable: true })
    },
    { timeout: 40_000 },
  )
})
