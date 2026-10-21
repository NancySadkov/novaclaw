import { describe, expect, test } from "bun:test"
import { Cause, Effect, Exit, Fiber, Schema, Stream } from "effect"
import { LLMError, LLMEvent, TransportReason } from "@novaclaw/llm"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionRunner } from "@novaclaw/core/session/runner"
import { Tool } from "@novaclaw/core/tool/tool"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { HARNESS_SESSION, completeTurn, drive, makeLatch, makeRunnerHarness } from "./fixture/runner-harness"


const providerUnavailable = () =>
  new LLMError({ module: "test", method: "stream", reason: new TransportReason({ message: "Provider unavailable" }) })

const waitForExecution = (harness: ReturnType<typeof makeRunnerHarness>) =>
  Effect.gen(function* () {
    while (harness.executions.length === 0) yield* Effect.yieldNow
  })

const stopAfterFirstRequest = (harness: ReturnType<typeof makeRunnerHarness>) =>
  Effect.gen(function* () {
    const session = yield* SessionV2.Service
    const running = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
    while (harness.requests.length === 0) yield* Effect.yieldNow
    yield* session.interrupt(HARNESS_SESSION)
    yield* Fiber.await(running)
  })

describe("SessionRunnerLLM — tools blocked when the turn ends", () => {
  test("awaits started local tools before surfacing provider stream failure", async () => {
    const failure = providerUnavailable()
    const toolGate = makeLatch()
    const harness = makeRunnerHarness({
      turns: [
        Stream.concat(
          Stream.fromIterable([
            LLMEvent.stepStart({ index: 0 }),
            LLMEvent.toolCall({ id: "call-before-failure", name: "echo", input: { text: "settle" } }),
          ]),
          Stream.fail(failure),
        ),
      ],
    })
    harness.controls.toolGate = toolGate

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Settle before failing" }),
          resume: false,
        })
        const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* waitForExecution(harness)
        yield* Effect.yieldNow
        toolGate.open()
        expect(yield* Fiber.join(run).pipe(Effect.flip), "the failure still reaches the caller").toBe(failure)
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — started tools settle before the failure surfaces",
    )

    expect(context).toMatchObject([
      { type: "user", text: "Settle before failing" },
      {
        type: "assistant",
        content: [
          { type: "tool", id: "call-before-failure", state: { status: "completed", structured: { text: "settle" } } },
        ],
      },
    ])
  })

  test("durably fails blocked local tools when a provider turn is interrupted", async () => {
    const toolGate = makeLatch()
    const harness = makeRunnerHarness({
      turns: [
        Stream.concat(
          Stream.fromIterable([
            LLMEvent.stepStart({ index: 0 }),
            LLMEvent.toolCall({ id: "call-before-interrupt", name: "echo", input: { text: "blocked" } }),
          ]),
          Stream.never,
        ),
        [],
      ],
    })
    harness.controls.toolGate = toolGate

    const { afterInterrupt, afterReplay } = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Interrupt blocked tool" }),
          resume: false,
        })
        const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* waitForExecution(harness)
        yield* session.interrupt(HARNESS_SESSION)
        toolGate.open()

        expect(yield* Fiber.await(run), "an interrupted run fails").toMatchObject({ _tag: "Failure" })
        yield* session.interrupt(HARNESS_SESSION)
        const afterInterrupt = yield* session.context(HARNESS_SESSION)

        yield* harness.replayProjection(HARNESS_SESSION)
        const afterReplay = yield* session.context(HARNESS_SESSION)

        harness.requests.length = 0
        yield* stopAfterFirstRequest(harness)
        return { afterInterrupt, afterReplay }
      }),
      "claim — blocked tools fail durably on interruption",
    )

    const expected = [
      { type: "user", text: "Interrupt blocked tool" },
      {
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call-before-interrupt",
            state: { status: "error", error: { type: "unknown", message: "echo interrupted, result unknown." } },
          },
        ],
      },
    ]
    expect(afterInterrupt).toMatchObject(expected)
    expect(afterReplay, "the failure is durable, not just live").toMatchObject(expected)
    expect(harness.requests[0]?.messages.map((message) => message.role)).toEqual(["user", "assistant", "tool"])
  })

  test("keeps a local tool result that ran before a provider error", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.toolCall({ id: "call-before-provider-error", name: "echo", input: { text: "settled" } }),
          LLMEvent.providerError({ message: "Provider unavailable" }),
        ],
      ],
    })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Do not continue failed provider" }),
          resume: false,
        })
        const running = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        while (harness.executions.length === 0) yield* Effect.yieldNow
        yield* session.interrupt(HARNESS_SESSION)
        yield* Fiber.await(running)
      }),
      "claim — a provider error does not lose the tool result",
    )

    expect(harness.executions).toEqual(["settled"])
    expect(harness.requests.length, "the failed turn reached the provider").toBeGreaterThanOrEqual(1)
  })

  test("interrupts a blocked provider turn without local tool execution", async () => {
    const streamStarted = makeLatch()
    const streamGate = makeLatch()
    const harness = makeRunnerHarness({ turns: [completeTurn("t1", "One")] })
    harness.controls.streamStarted = streamStarted
    harness.controls.streamGate = streamGate

    const exit = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Interrupt provider" }),
          resume: false,
        })
        const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => streamStarted.promise)
        yield* session.interrupt(HARNESS_SESSION)
        const exit = yield* Fiber.await(run)
        streamGate.open()
        yield* session.interrupt(HARNESS_SESSION)
        return exit
      }),
      "claim — a blocked provider turn interrupts cleanly",
    )

    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause), "interrupted, not errored").toBeTrue()
    expect(harness.requests).toHaveLength(1)
  })

  test("durably fails blocked local tools when interrupted while awaiting settlement", async () => {
    const toolGate = makeLatch()
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.toolCall({ id: "call-await-interrupt", name: "echo", input: { text: "blocked" } }),
          LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
          LLMEvent.finish({ reason: "tool-calls" }),
        ],
      ],
    })
    harness.controls.toolGate = toolGate

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Interrupt tool settlement" }),
          resume: false,
        })
        const runner = yield* SessionRunner.Service
        const run = yield* runner.run({ sessionID: HARNESS_SESSION, force: true }).pipe(Effect.forkChild)
        yield* waitForExecution(harness)
        yield* Fiber.interrupt(run)
        toolGate.open()

        expect(yield* Fiber.await(run)).toMatchObject({ _tag: "Failure" })
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — tools awaiting settlement fail durably on interrupt",
    )

    expect(context).toMatchObject([
      { type: "user", text: "Interrupt tool settlement" },
      {
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call-await-interrupt",
            state: { status: "error", error: { type: "unknown", message: "echo interrupted, result unknown." } },
          },
        ],
      },
    ])
  })
})
