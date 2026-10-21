import { describe, expect, test } from "bun:test"
import { DateTime, Deferred, Effect, Fiber } from "effect"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionEvent } from "@novaclaw/core/session/event"
import { SessionInput } from "@novaclaw/core/session/input"
import { SessionMessage } from "@novaclaw/core/session/message"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionRunner } from "@novaclaw/core/session/runner"
import { HARNESS_SESSION, awaitMarkedStep, completeTurn, drive, makeRunnerHarness, messageRoles } from "./fixture/runner-harness"


const stopAfterText = <A, E>(run: Effect.Effect<A, E, never>, marker: string) =>
  Effect.gen(function* () {
    const session = yield* SessionV2.Service
    const done = yield* awaitMarkedStep(marker)
    yield* Effect.yieldNow
    const running = yield* run.pipe(Effect.forkChild)
    yield* Deferred.await(done)
    yield* session.interrupt(HARNESS_SESSION)
    yield* Fiber.interrupt(running)
    yield* Fiber.await(running)
  })

const orphanToolCall = (input: {
  callID: string
  assistantMessageID: SessionMessage.ID
  providerExecuted: boolean
  stopAfterInputStart?: boolean
  metadata?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}) =>
  Effect.gen(function* () {
    const events = yield* EventV2.Service
    yield* events.publish(SessionEvent.Step.Started, {
      sessionID: HARNESS_SESSION,
      assistantMessageID: input.assistantMessageID,
      timestamp: yield* DateTime.now,
      agent: "build",
      model: { id: ModelV2.ID.make("harness-model"), providerID: ProviderV2.ID.make("harness") },
    })
    yield* events.publish(SessionEvent.Tool.Input.Started, {
      sessionID: HARNESS_SESSION,
      timestamp: yield* DateTime.now,
      assistantMessageID: input.assistantMessageID,
      callID: input.callID,
      name: "echo",
    })
    if (input.stopAfterInputStart) return
    yield* events.publish(SessionEvent.Tool.Input.Ended, {
      sessionID: HARNESS_SESSION,
      timestamp: yield* DateTime.now,
      assistantMessageID: input.assistantMessageID,
      callID: input.callID,
      text: '{"text":"stale"}',
    })
    yield* events.publish(SessionEvent.Tool.Called, {
      sessionID: HARNESS_SESSION,
      timestamp: yield* DateTime.now,
      assistantMessageID: input.assistantMessageID,
      callID: input.callID,
      tool: "echo",
      sideEffect: "external-unknown",
      input: { text: "stale" },
      provider: input.metadata
        ? { executed: input.providerExecuted, metadata: input.metadata }
        : { executed: input.providerExecuted },
    })
  })

describe("SessionRunnerLLM — recovery from a prior process", () => {
  test("an automatic wake with no pending input durably steers an interrupted provider turn back into the task", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("t1", "Recovered and continued")] })
    const recovery = {
      attemptID: EventV2.ID.create(),
      assistantMessageID: SessionMessage.ID.create(),
      model: { id: ModelV2.ID.make("harness-model"), providerID: ProviderV2.ID.make("harness") },
      startedAt: DateTime.makeUnsafe(1234),
      toolProtocol: true,
    }

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const events = yield* EventV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Finish the interrupted task" }),
          resume: false,
        })
        yield* SessionInput.promoteNextQueued((yield* Database.Service).db, events, HARNESS_SESSION)
        yield* events.publish(SessionEvent.ProviderAttempt.Started, {
          sessionID: HARNESS_SESSION,
          timestamp: recovery.startedAt,
          recovery,
        })

        expect(yield* SessionInput.hasPending((yield* Database.Service).db, HARNESS_SESSION, "steer")).toBe(false)
        expect(yield* SessionInput.hasPending((yield* Database.Service).db, HARNESS_SESSION, "queue")).toBe(false)
        const run = yield* SessionRunner.Service.use((runner) =>
          runner.run({ sessionID: HARNESS_SESSION, force: false }),
        ).pipe(Effect.forkChild)
        while (
          !harness.requests.some((request) =>
            JSON.stringify(request.messages).includes("Recover and proceed."),
          )
        )
          yield* Effect.yieldNow
        yield* Fiber.interrupt(run)
      }),
      "claim — provider process loss resumes the task",
    )

    const continued = harness.requests.find((request) =>
      JSON.stringify(request.messages).includes("Recover and proceed."),
    )
    expect(continued, "the recovery steer never reached the model").toBeDefined()
    expect(continued?.messages.some((message) => message.role === "user")).toBe(true)
  })

  test("durably fails local tools left running by a prior process before continuing", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("t1", "One")] })
    const assistantMessageID = SessionMessage.ID.create()

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const events = yield* EventV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Recover interrupted tool" }),
          resume: false,
        })
        yield* SessionInput.promoteNextQueued((yield* Database.Service).db, events, HARNESS_SESSION)
        yield* orphanToolCall({ callID: "call-interrupted", assistantMessageID, providerExecuted: false })

        harness.requests.length = 0
        yield* stopAfterText(session.resume(HARNESS_SESSION), "One")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — orphaned local tool closed before continuing",
    )

    expect(harness.requests).toHaveLength(1)
    expect(messageRoles(harness.requests[0]!)).toEqual(["user", "assistant", "tool"])
    expect(context).toMatchObject([
      { type: "user", text: "Recover interrupted tool" },
      {
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call-interrupted",
            state: { status: "error", error: { type: "unknown", message: "echo interrupted, result unknown." } },
          },
        ],
      },
      { type: "assistant", finish: "stop" },
    ])
  })

  test("durably fails hosted tools left running by a prior process before continuing inline", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("t1", "One")] })
    const assistantMessageID = SessionMessage.ID.create()

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const events = yield* EventV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Recover interrupted hosted tool" }),
          resume: false,
        })
        yield* SessionInput.promoteNextQueued((yield* Database.Service).db, events, HARNESS_SESSION)
        yield* orphanToolCall({
          callID: "call-hosted-interrupted",
          assistantMessageID,
          providerExecuted: true,
          metadata: { openai: { itemId: "call-hosted-interrupted" } },
        })

        harness.requests.length = 0
        yield* stopAfterText(session.resume(HARNESS_SESSION), "One")
      }),
      "claim — orphaned hosted tool closed inline",
    )

    expect(harness.requests).toHaveLength(1)
    expect(
      messageRoles(harness.requests[0]!),
      "a hosted orphan is answered INSIDE the assistant message, not as a separate tool message",
    ).toEqual(["user", "assistant"])
    expect(harness.requests[0]?.messages[1]?.content).toMatchObject([
      {
        type: "tool-call",
        id: "call-hosted-interrupted",
        providerExecuted: true,
        providerMetadata: { openai: { itemId: "call-hosted-interrupted" } },
      },
      { type: "tool-result", id: "call-hosted-interrupted", providerExecuted: true, result: { type: "error" } },
    ])
  })

  test("durably fails pending tool input left by a prior process before continuing", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("t1", "One")] })
    const assistantMessageID = SessionMessage.ID.create()

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const events = yield* EventV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Recover pending tool input" }),
          resume: false,
        })
        yield* SessionInput.promoteNextQueued((yield* Database.Service).db, events, HARNESS_SESSION)
        yield* orphanToolCall({
          callID: "call-pending-interrupted",
          assistantMessageID,
          providerExecuted: false,
          stopAfterInputStart: true,
        })

        harness.requests.length = 0
        yield* stopAfterText(session.resume(HARNESS_SESSION), "One")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — orphaned pending tool input closed",
    )

    expect(harness.requests).toHaveLength(1)
    expect(messageRoles(harness.requests[0]!)).toEqual(["user", "assistant", "tool"])
    expect(context).toMatchObject([
      { type: "user", text: "Recover pending tool input" },
      {
        type: "assistant",
        content: [{ type: "tool", id: "call-pending-interrupted", state: { status: "error" } }],
      },
      { type: "assistant", finish: "stop" },
    ])
  })
})
