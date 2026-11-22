import { describe, expect, test } from "bun:test"
import { Duration, Effect, Fiber, Stream } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { LLM, LLMError, LLMEvent, Message, Model, SystemPart, TransportReason, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { ProviderStreamLiveness } from "@novaclaw/core/session/runner/provider-stream-liveness"

const model = Model.make({
  id: "append-only",
  provider: "test",
  route: OpenAIChat.route.with({ limits: { context: 32_768, output: 16_384 } }),
})

const conversation = (filler: number) => [
  Message.user("Fix the renderer. " + "context ".repeat(filler)),
  Message.assistant("Looking at engine.c now."),
  Message.user("Newest instruction"),
]

const compact = async (input: {
  readonly messages: ReturnType<typeof conversation>
  readonly stream?: (request: LLMRequest) => Stream.Stream<LLMEvent, LLMError>
}) => {
  const requests: LLMRequest[] = []
  const retries: SessionCompaction.SummaryRetry[] = []
  const compactor = SessionCompaction.make({
    events: { publish: () => Effect.void } as never,
    llm: {
      stream: (request: LLMRequest) => {
        requests.push(request)
        if (input.stream !== undefined && requests.length === 1) return input.stream(request)
        return Stream.fromIterable<LLMEvent>([
          LLMEvent.textDelta({ id: "s", text: "## Goal\n- keep going" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
        ])
      },
    },
    prefixHash: () => Effect.succeed("0".repeat(64)),
  })
  const cycle = compactor.compactAfterOverflow({
    sessionID: "ses_append_only" as never,
    model,
    request: LLM.request({ model, system: [SystemPart.make("rules")], messages: input.messages, tools: [] }),
    entries: [
      { seq: 1, message: { type: "user", text: "Fix the renderer." } },
      { seq: 2, message: { type: "user", text: "Newest instruction" } },
    ] as never,
    onSummaryFailure: (retry) =>
      Effect.sync(() => {
        retries.push(retry)
        return "retry" as const
      }),
  })
  const compacted = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(cycle)
      for (let tick = 0; tick < 40 && fiber.pollUnsafe() === undefined; tick += 1) {
        yield* Effect.yieldNow
        yield* TestClock.adjust(Duration.minutes(1))
      }
      return yield* Fiber.join(fiber)
    }).pipe(Effect.provide(TestClock.layer())),
  )
  return { compacted, requests, retries }
}

describe("the summary request is the cached prompt with the instruction appended", () => {
  test("🔴 at the threshold nothing is trimmed: the request appends and the summary takes the room left", async () => {
    const messages = conversation(12_000)
    const { compacted, requests } = await compact({ messages })
    expect(compacted).toBe(true)
    const sent = requests[0]!
    expect(sent.messages.slice(0, messages.length)).toEqual(messages)
    expect(sent.messages.length).toBeGreaterThan(messages.length)
    expect(sent.generation?.maxTokens).toBeGreaterThanOrEqual(SessionCompaction.MIN_APPEND_SUMMARY_TOKENS)
    expect(sent.generation?.maxTokens).toBeLessThan(8_192)
  })

  test("a conversation with no room left for the summary is trimmed from the end instead", async () => {
    const messages = conversation(30_000)
    const { requests } = await compact({ messages })
    expect(requests[0]!.messages.length).toBeLessThanOrEqual(messages.length)
    expect(requests[0]!.messages[0]).not.toEqual(messages[messages.length - 1])
  })

  test("🔴 a first-token timeout is reported as the model still reading, not as an outage", async () => {
    const messages = conversation(200)
    const { compacted, retries } = await compact({
      messages,
      stream: () =>
        Stream.fail(
          new LLMError({
            module: "test",
            method: "stream",
            reason: new TransportReason({ kind: "Timeout", message: "no first event" }),
          }),
        ),
    })
    expect(compacted).toBe(true)
    expect(retries.map((retry) => retry.failure)).toEqual(["prefill-timeout"])
  })
})

describe("the first-token bound grows with the prompt", () => {
  test("a small prompt keeps the configured bound", () => {
    expect(ProviderStreamLiveness.prefillBoundForPrompt(180_000, 10_000)).toBe(180_000)
  })

  test("a large prompt gets the time a cold read needs at the floor rate", () => {
    const tokens = 180_000
    expect(ProviderStreamLiveness.prefillBoundForPrompt(180_000, tokens)).toBe(
      Math.ceil((tokens / ProviderStreamLiveness.COLD_PREFILL_TOKENS_PER_SECOND) * 1_000),
    )
  })

  test("a disabled bound stays disabled", () => {
    expect(ProviderStreamLiveness.prefillBoundForPrompt(0, 500_000)).toBe(0)
  })
})
