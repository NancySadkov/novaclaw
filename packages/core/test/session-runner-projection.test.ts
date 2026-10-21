import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, drive, makeRunnerHarness, resumeAndStop, resumeUntil } from "./fixture/runner-harness"


describe("SessionRunnerLLM — stream projection", () => {
  test("rejects duplicate streamed text starts", async () => {
    const harness = makeRunnerHarness({
      turns: [[LLMEvent.textStart({ id: "text-1" }), LLMEvent.textStart({ id: "text-1" })]],
    })

    const defect = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        return yield* session.resume(HARNESS_SESSION).pipe(Effect.catchDefect(Effect.succeed))
      }),
      "claim — duplicate text start rejected",
    )

    expect(defect).toBe("Duplicate text start: text-1")
  })

  test("rejects malformed streamed tool input ordering", async () => {
    const harness = makeRunnerHarness({
      turns: [[LLMEvent.toolInputDelta({ id: "call-1", name: "read", text: "{}" })]],
    })

    const defect = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        return yield* session.resume(HARNESS_SESSION).pipe(Effect.catchDefect(Effect.succeed))
      }),
      "claim — tool input delta before start rejected",
    )

    expect(defect).toBe("Tool input delta before start: call-1")
  })

  test("keeps interleaved assistant text blocks separate", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.textStart({ id: "text-1" }),
          LLMEvent.textStart({ id: "text-2" }),
          LLMEvent.textDelta({ id: "text-1", text: "First" }),
          LLMEvent.textDelta({ id: "text-2", text: "Second" }),
          LLMEvent.textEnd({ id: "text-1" }),
          LLMEvent.textEnd({ id: "text-2" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
          LLMEvent.finish({ reason: "stop" }),
        ],
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Two blocks" }),
          resume: false,
        })
        yield* resumeUntil("Second")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — interleaved text blocks stay separate",
    )

    expect(context).toMatchObject([
      { type: "user", text: "Two blocks" },
      {
        type: "assistant",
        content: [
          { type: "text", id: "text-1", text: "First" },
          { type: "text", id: "text-2", text: "Second" },
        ],
      },
    ])
  })

  test("transitions streamed raw tool input to parsed called input", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.toolInputStart({ id: "call-parsed", name: "web_search" }),
          LLMEvent.toolInputDelta({ id: "call-parsed", name: "web_search", text: '{"query":"hello"}' }),
          LLMEvent.toolInputEnd({ id: "call-parsed", name: "web_search" }),
          LLMEvent.toolCall({
            id: "call-parsed",
            name: "web_search",
            input: { query: "hello" },
            providerExecuted: true,
          }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
          LLMEvent.finish({ reason: "stop" }),
        ],
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Call provider tool" }),
          resume: false,
        })
        yield* resumeAndStop()
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — raw tool input becomes parsed called input",
    )

    expect(context).toMatchObject([
      { type: "user", text: "Call provider tool" },
      {
        type: "assistant",
        content: [{ type: "tool", id: "call-parsed", state: { status: "error", input: { query: "hello" } } }],
      },
    ])
  })

  test("projects reasoning and tool events without executing or continuing tools", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.reasoningStart({ id: "reasoning-1" }),
          LLMEvent.reasoningDelta({ id: "reasoning-1", text: "Think" }),
          LLMEvent.reasoningEnd({ id: "reasoning-1" }),
          LLMEvent.toolInputStart({ id: "call-error", name: "write" }),
          LLMEvent.toolInputDelta({ id: "call-error", name: "write", text: '{"path":"README.md"}' }),
          LLMEvent.toolInputEnd({ id: "call-error", name: "write" }),
          LLMEvent.toolCall({
            id: "call-error",
            name: "write",
            input: { path: "README.md" },
            providerExecuted: true,
          }),
          LLMEvent.toolError({ id: "call-error", name: "write", message: "Denied" }),
          LLMEvent.toolResult({ id: "call-error", name: "write", result: { type: "error", value: "Denied" } }),
          LLMEvent.toolCall({
            id: "call-provider",
            name: "web_search",
            input: { query: "hello" },
            providerExecuted: true,
            providerMetadata: { fake: { source: "provider" } },
          }),
          LLMEvent.toolResult({
            id: "call-provider",
            name: "web_search",
            result: {
              type: "content",
              value: [
                { type: "text", text: "Hello" },
                { type: "file", uri: "data:image/png;base64,aGVsbG8=", mime: "image/png", name: "hello.png" },
              ],
            },
            providerExecuted: true,
            providerMetadata: { fake: { source: "provider" } },
          }),
          LLMEvent.stepFinish({
            index: 0,
            reason: "tool-calls",
            usage: {
              inputTokens: 10,
              nonCachedInputTokens: 8,
              outputTokens: 4,
              reasoningTokens: 1,
              cacheReadInputTokens: 2,
            },
          }),
          LLMEvent.finish({ reason: "tool-calls" }),
        ],
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Use tools" }), resume: false })
        yield* resumeAndStop()
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — provider-executed tools are projected, not run",
    )

    expect(harness.requests, "no continuation turn — nothing local was owed").toHaveLength(1)
    expect(harness.requests[0]?.tools.map((tool) => tool.name)).toEqual(["echo", "defect"])
    expect(harness.executions, "no local tool ran").toEqual([])
    expect(context).toMatchObject([
      { type: "user", text: "Use tools" },
      {
        type: "assistant",
        finish: "tool-calls",
        tokens: { input: 8, output: 3, reasoning: 1, cache: { read: 2, write: 0 } },
        content: [
          { type: "reasoning", id: "reasoning-1", text: "Think" },
          {
            type: "tool",
            id: "call-error",
            name: "write",
            state: { status: "error", input: { path: "README.md" }, error: { type: "unknown", message: "Denied" } },
          },
          {
            type: "tool",
            id: "call-provider",
            name: "web_search",
            provider: { executed: true, metadata: { fake: { source: "provider" } } },
            state: {
              status: "completed",
              input: { query: "hello" },
              structured: {},
              content: [
                { type: "text", text: "Hello" },
                { type: "file", mime: "image/png", uri: "data:image/png;base64,aGVsbG8=", name: "hello.png" },
              ],
            },
          },
        ],
      },
    ])
  })
})
