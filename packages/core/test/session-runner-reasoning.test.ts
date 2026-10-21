import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"


describe("SessionRunnerLLM — reasoning round trip", () => {
  test("restores durable reasoning provider metadata in a second-turn request", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.reasoningStart({ id: "reasoning-anthropic" }),
          LLMEvent.reasoningDelta({ id: "reasoning-anthropic", text: "Signed thought" }),
          LLMEvent.reasoningEnd({
            id: "reasoning-anthropic",
            providerMetadata: { anthropic: { signature: "sig_1" } },
          }),
          LLMEvent.reasoningStart({
            id: "reasoning-openai",
            providerMetadata: { openai: { itemId: "rs_1", reasoningEncryptedContent: null } },
          }),
          LLMEvent.reasoningDelta({ id: "reasoning-openai", text: "Encrypted thought" }),
          LLMEvent.reasoningEnd({
            id: "reasoning-openai",
            providerMetadata: { openai: { itemId: "rs_1", reasoningEncryptedContent: "encrypted-state" } },
          }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
          LLMEvent.finish({ reason: "stop" }),
        ],
        completeTurn("t2", "Done"),
        completeTurn("t3", "Continued"),
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Think first" }),
          resume: false,
        })
        yield* resumeUntil("Done")
        yield* harness.replayProjection(HARNESS_SESSION)
        const context = yield* session.context(HARNESS_SESSION)

        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Continue" }), resume: false })
        yield* resumeUntil("Continued")
        return context
      }),
      "claim — reasoning metadata survives to the next request",
    )

    const human = (messages: readonly unknown[]) =>
      (messages as Array<{ type: string; text?: string }>).filter(
        (m) => (m.type === "user" || m.type === "assistant") && !String(m.text ?? "").startsWith("[Automated NovaClaw"),
      )
    expect(human(context)).toMatchObject([
      { type: "user", text: "Think first" },
      {
        type: "assistant",
        content: [
          { type: "reasoning", text: "Signed thought", providerMetadata: { anthropic: { signature: "sig_1" } } },
          {
            type: "reasoning",
            text: "Encrypted thought",
            providerMetadata: { openai: { itemId: "rs_1", reasoningEncryptedContent: "encrypted-state" } },
          },
        ],
      },
      { type: "assistant", finish: "stop" },
    ])

    expect(harness.requests[1]?.messages[1]?.content).toEqual([
      { type: "reasoning", text: "Signed thought", providerMetadata: { anthropic: { signature: "sig_1" } } },
      {
        type: "reasoning",
        text: "Encrypted thought",
        providerMetadata: { openai: { itemId: "rs_1", reasoningEncryptedContent: "encrypted-state" } },
      },
    ])
  })
})
