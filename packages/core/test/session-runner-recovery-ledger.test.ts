import { describe, expect, test } from "bun:test"
import { DateTime, Effect, Fiber } from "effect"
import { InvalidProviderOutputReason, InvalidRequestReason, LLMError, QuotaExceededReason } from "@novaclaw/llm"
import { Stream } from "effect"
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
import { ProviderRecovery } from "@novaclaw/core/session/runner/provider-recovery"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeAndStop, resumeUntil } from "./fixture/runner-harness"


const staleModel = { id: ModelV2.ID.make("stale-model"), providerID: ProviderV2.ID.make("harness") }

const publishStrandedAttempt = (startedAt: DateTime.Utc) =>
  Effect.gen(function* () {
    const events = yield* EventV2.Service
    const db = (yield* Database.Service).db
    yield* SessionV2.Service.pipe(
      Effect.flatMap((session) =>
        session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Finish the interrupted task" }),
          resume: false,
        }),
      ),
    )
    yield* SessionInput.promoteNextQueued(db, events, HARNESS_SESSION)
    yield* events.publish(SessionEvent.ProviderAttempt.Started, {
      sessionID: HARNESS_SESSION,
      timestamp: startedAt,
      recovery: {
        attemptID: EventV2.ID.create(),
        assistantMessageID: SessionMessage.ID.create(),
        model: staleModel,
        startedAt,
        dispatchedAt: startedAt,
        toolProtocol: false,
      },
    })
  })

const readRecoveryLedger = Effect.gen(function* () {
  const all = yield* (yield* SettingsConfigStore.Service).all()
  return ProviderRecovery.decode(all["provider_recovery"])
})

describe("SessionRunnerLLM — the recovery ledger learns what the turn could not file", () => {
  test("an unreadable provider stream retries, then continues through durable recovery", async () => {
    const unreadable = new LLMError({
      module: "test",
      method: "stream",
      reason: new InvalidProviderOutputReason({ message: "Failed to read compatible-chat stream" }),
    })
    const harness = makeRunnerHarness({
      turns: [
        Stream.fail(unreadable),
        Stream.fail(unreadable),
        completeTurn("t-recover", "Recovered after the stream failed"),
      ],
      providerRecoveryStore: true,
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Continue the task" }),
          resume: false,
        })
        yield* resumeUntil("Recovered after the stream failed")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — an unreadable stream must not halt after its quick retry",
    )

    expect(harness.requests).toHaveLength(3)
    expect(context.at(-1)).toMatchObject({ type: "assistant", finish: "stop" })
  }, 15_000)

  test("a quota refusal continues the drain instead of halting it on the dead route", async () => {
    const quota = new LLMError({
      module: "test",
      method: "stream",
      reason: new QuotaExceededReason({ message: "Go usage limit exceeded." }),
    })
    const harness = makeRunnerHarness({
      turns: [completeTurn("t-discarded", "discarded"), completeTurn("t-recover", "Recovered on the substitute")],
      providerRecoveryStore: true,
    })
    harness.controls.streamFailure = quota
    harness.controls.modelResolveHook = Effect.sync(() => {
      if (harness.requests.length >= 1) harness.controls.streamFailure = undefined
    })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Do quota-sensitive work" }),
          resume: false,
        })
        yield* resumeUntil("Recovered on the substitute")
      }),
      "claim — a throttled account reroutes the same drain",
    )

    expect(
      harness.requests,
      "a quota refusal halted the drain after one request instead of continuing it",
    ).toHaveLength(2)
    expect(harness.controls.providerFaults).toEqual(["outage"])
  })

  test("a provider rejecting the request itself is filed as a refusal, not an outage", async () => {
    const rejected = new LLMError({
      module: "test",
      method: "stream",
      reason: new InvalidRequestReason({
        message: "Provider request failed with HTTP 400: reasoning_effort is not supported",
      }),
    })
    const harness = makeRunnerHarness({
      turns: [completeTurn("t-discarded", "discarded"), completeTurn("t-recover", "Continued after the refusal")],
      providerRecoveryStore: true,
    })
    harness.controls.streamFailure = rejected
    harness.controls.modelResolveHook = Effect.sync(() => {
      if (harness.requests.length >= 1) harness.controls.streamFailure = undefined
    })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Do the work" }),
          resume: false,
        })
        yield* resumeUntil("Continued after the refusal")
      }),
      "claim — a refused request is told apart from a dead endpoint",
    )

    expect(
      harness.controls.providerFaults,
      "a 400 was filed as an outage, so a reachability probe would clear it and pull the officer back",
    ).toEqual(["refusal"])
  })

  test("abandoning a stranded attempt files its route, so the next turn routes around it", async () => {
    const harness = makeRunnerHarness({
      turns: [completeTurn("t1", "Recovered and continued")],
      providerRecoveryStore: true,
    })
    const state = await drive(
      harness,
      Effect.gen(function* () {
        yield* publishStrandedAttempt(DateTime.makeUnsafe(1234))
        const db = (yield* Database.Service).db
        const events = yield* EventV2.Service
        expect(yield* SessionInput.hasPending(db, HARNESS_SESSION, "steer")).toBe(false)
        expect(yield* SessionInput.hasPending(db, HARNESS_SESSION, "queue")).toBe(false)
        yield* resumeAndStop()
        return yield* readRecoveryLedger
      }),
      "claim — a latch older than the stall window is endpoint evidence",
    )

    expect(harness.requests).toHaveLength(1)
    expect(
      state["harness/stale-model"]?.failures,
      "the stranded route left no durable verdict, so resolution will select it again",
    ).toBe(2)
  })

  test("a young latch files nothing — supersession is not endpoint evidence", async () => {
    const harness = makeRunnerHarness({
      turns: [completeTurn("t1", "Recovered and continued")],
      providerRecoveryStore: true,
    })
    const state = await drive(
      harness,
      Effect.gen(function* () {
        yield* publishStrandedAttempt(yield* DateTime.now)
        yield* resumeAndStop()
        return yield* readRecoveryLedger
      }),
      "claim — a fresh latch is preemption, not a hang",
    )

    expect(harness.requests).toHaveLength(1)
    expect(state["harness/stale-model"]).toBeUndefined()
  })
})
