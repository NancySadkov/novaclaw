import { describe, expect, test } from "bun:test"
import { Effect, Schema, Stream } from "effect"
import { InvalidProviderOutputReason, LLMError, LLMEvent, TransportReason } from "@novaclaw/llm"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { ApplicationTools } from "@novaclaw/core/tool/application-tools"
import { Tool } from "@novaclaw/core/tool/tool"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeAndStop, resumeUntil } from "./fixture/runner-harness"


describe("SessionRunnerLLM — provider errors", () => {
  test("a provider error after a tool call continues without executing the tool twice", async () => {
    let writes = 0
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.toolCall({ id: "call-write-once", name: "write_once", input: {} }),
          LLMEvent.providerError({ message: "stream failed after tool call", retryable: false }),
        ],
        completeTurn("recovered", "Continued after the recorded write"),
      ],
      providerRecoveryStore: true,
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        yield* (yield* ApplicationTools.Service).register({
          write_once: Tool.make({
            description: "Record one write",
            input: Schema.Struct({}),
            output: Schema.Struct({ done: Schema.Boolean }),
            execute: () =>
              Effect.sync(() => {
                writes++
                return { done: true }
              }),
          }),
        })
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Run the write and continue" }),
          resume: false,
        })
        yield* resumeUntil("Continued after the recorded write")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a settled tool call survives provider recovery",
    )

    expect(writes).toBe(1)
    expect(harness.requests).toHaveLength(2)
    expect(JSON.stringify(harness.requests[1]?.messages)).toContain("call-write-once")
    expect(context.at(-1)).toMatchObject({ type: "assistant", finish: "stop" })
  })

  test("an explicitly non-retryable provider request enters route recovery and continues the drain", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.providerError({
            message: "reasoning_content is required",
            retryable: false,
          }),
        ],
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.textStart({ id: "recovered" }),
          LLMEvent.textDelta({ id: "recovered", text: "Recovered" }),
          LLMEvent.textEnd({ id: "recovered" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
          LLMEvent.finish({ reason: "stop" }),
        ],
      ],
      providerRecoveryStore: true,
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Keep working" }),
          resume: false,
        })
        yield* resumeUntil("Recovered")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a provider rejection can recover on another route",
    )

    expect(harness.requests).toHaveLength(2)
    expect(context).toMatchObject([
      { type: "user", text: "Keep working" },
      { type: "assistant", finish: "error", error: { retryable: true } },
      { type: "assistant", finish: "stop", content: [{ type: "text", text: "Recovered" }] },
    ])
  })

  test("projects provider errors as terminal assistant step failures", async () => {
    const harness = makeRunnerHarness({
      turns: [[LLMEvent.stepStart({ index: 0 }), LLMEvent.providerError({ message: "Provider unavailable" })]],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Fail durably" }),
          resume: false,
        })
        yield* resumeAndStop()
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — provider error is a terminal assistant failure",
    )

    expect(harness.requests, "a provider error must not be retried into a second turn").toHaveLength(1)
    expect(context).toMatchObject([
      { type: "user", text: "Fail durably" },
      { type: "assistant", finish: "error", error: { type: "unknown", message: "Provider unavailable" } },
    ])
  })

  test("projects provider errors emitted before assistant step start", async () => {
    const harness = makeRunnerHarness({
      turns: [[LLMEvent.providerError({ message: "Provider unavailable" })]],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Fail before step" }),
          resume: false,
        })
        yield* resumeAndStop()
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — provider error before any step start",
    )

    expect(harness.requests).toHaveLength(1)
    expect(context).toMatchObject([
      { type: "user", text: "Fail before step" },
      { type: "assistant", finish: "error", error: { type: "unknown", message: "Provider unavailable" } },
    ])
  })

  test("does not recover context overflow after durable assistant output", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.textStart({ id: "text-partial" }),
          LLMEvent.textDelta({ id: "text-partial", text: "Partial" }),
          LLMEvent.textEnd({ id: "text-partial" }),
          LLMEvent.providerError({ message: "prompt too long", classification: "context-overflow" }),
        ],
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Fail after output" }),
          resume: false,
        })
        yield* resumeUntil("Partial")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — no overflow recovery once output is durable",
    )

    expect(harness.requests, "no compaction, no retry — the turn is half-spoken").toHaveLength(1)
    expect(context).toMatchObject([
      { type: "user", text: "Fail after output" },
      {
        type: "assistant",
        finish: "error",
        error: { message: "prompt too long" },
        content: [{ type: "text", text: "Partial" }],
      },
    ])
  })

  test("accepts a malformed stream tail as broken context and continues without replaying the request", async () => {
    const harness = makeRunnerHarness({
      turns: [
        Stream.concat(
          Stream.fromIterable([
            LLMEvent.stepStart({ index: 0 }),
            LLMEvent.textStart({ id: "text-broken" }),
            LLMEvent.textDelta({ id: "text-broken", text: "Usable partial" }),
          ]),
          Stream.fail(
            new LLMError({
              module: "test",
              method: "stream",
              reason: new InvalidProviderOutputReason({ message: "truncated SSE frame" }),
            }),
          ),
        ),
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.textStart({ id: "text-recovered" }),
          LLMEvent.textDelta({ id: "text-recovered", text: "Recovered" }),
          LLMEvent.textEnd({ id: "text-recovered" }),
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
          prompt: Prompt.make({ text: "Survive a broken reply" }),
          resume: false,
        })
        yield* resumeUntil("Recovered")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a malformed tail becomes broken context, not a replay",
    )

    expect(harness.requests).toHaveLength(2)
    expect(harness.requests[1]?.messages.at(-1)?.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "text", text: expect.stringContaining("previous provider reply ended") }),
      ]),
    )
    expect(context).toMatchObject([
      { type: "user", text: "Survive a broken reply" },
      { type: "assistant", finish: "broken", content: [{ type: "text", text: "Usable partial" }] },
      { type: "assistant", finish: "stop", content: [{ type: "text", text: "Recovered" }] },
    ])
  })

  test("projects raw provider stream failures as terminal assistant step failures", async () => {
    const failure = new LLMError({
      module: "test",
      method: "stream",
      reason: new TransportReason({ message: "Provider unavailable" }),
    })
    const harness = makeRunnerHarness({ turns: [Stream.fail(failure)] })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Fail raw stream durably" }),
          resume: false,
        })
        expect(yield* session.resume(HARNESS_SESSION).pipe(Effect.flip)).toBe(failure)
        yield* harness.replayProjection(HARNESS_SESSION)
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a raw stream failure is durable",
    )

    expect(context).toMatchObject([
      { type: "user", text: "Fail raw stream durably" },
      { type: "assistant", finish: "error", error: { type: "unknown", message: "Provider unavailable" } },
    ])
  })

  test("reports an empty provider response as a terminal assistant failure", async () => {
    const harness = makeRunnerHarness({ turns: [[]] })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Answer me" }),
          resume: false,
        })
        yield* resumeAndStop()
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — an empty provider response is a named fault",
    )

    expect(harness.requests, "the empty stream is not retried into a second turn").toHaveLength(1)
    expect(context).toMatchObject([
      { type: "user", text: "Answer me" },
      {
        type: "assistant",
        finish: "error",
        error: { type: "unknown", message: "The provider returned an empty response" },
      },
    ])
  })
})
