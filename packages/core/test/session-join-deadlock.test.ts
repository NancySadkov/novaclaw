import { describe, expect, test } from "bun:test"
import { DateTime, Effect, Fiber, Stream } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { SessionEvent } from "@novaclaw/core/session/event"
import { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { SessionJoin } from "@novaclaw/core/session/join"
import { SessionInput } from "@novaclaw/core/session/input"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionTable } from "@novaclaw/core/session/sql"
import { testEffect } from "./lib/effect"


const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionProjector.node,
      SessionStore.node,
      SessionExecutionAttempt.node,
      SessionJoin.node,
    ]),
  ),
)

const CHILD = "ses_join_child" as SessionSchema.ID
const SIBLING = "ses_join_sibling" as SessionSchema.ID
const ABSENT = "ses_join_never" as SessionSchema.ID

const create = (id: SessionSchema.ID) =>
  Database.Service.use(({ db }) =>
    db
      .insert(SessionTable)
      .values({ id, slug: id, directory: "/join-test", title: id, version: "test" })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie),
  )

const finish = (events: EventV2.Interface, id: SessionSchema.ID, result: string) =>
  Effect.gen(function* () {
    yield* events.publish(SessionEvent.Completed, {
      sessionID: id,
      timestamp: yield* DateTime.now,
      result,
    } as never)
  })

describe("awaiting a child", () => {
  test("completion racing the projected-row read keeps diagnostics from the same interval", async () => {
    let sequenceReads = 0
    const event = (type: string, data: Record<string, unknown>) => ({ type, data }) as EventV2.Payload
    const join = SessionJoin.fromParts({
      sequence: () => Effect.succeed(sequenceReads++ === 0 ? -1 : 2),
      session: () => Effect.succeed({ result: "raced" } as SessionSchema.Info),
      attempt: () => Effect.succeed(undefined),
      events: {
        durable: () =>
          Stream.fromIterable([
            event(SessionEvent.Step.Ended.type, { tokens: { output: 3, reasoning: 4 } }),
            event(SessionEvent.Step.Failed.type, {
              error: { message: "bad request", _tag: "InvalidRequest", retryable: false, status: 400 },
            }),
            event(SessionEvent.Completed.type, { result: "raced" }),
          ]),
      } as unknown as EventV2.Interface,
    })

    expect(await Effect.runPromise(join.awaitCompletion({ childID: CHILD, timeoutMs: 1_000 }))).toEqual({
      completed: true,
      result: "raced",
      generatedAnyTokens: true,
      generatedTokens: 7,
      providerErrors: [{ message: "bad request", tag: "InvalidRequest", retryable: false, status: 400, count: 1 }],
    })
  })

  test("partial output is reported even when the failed stream has no usage total", async () => {
    const event = (type: string, data: Record<string, unknown>) => ({ type, data }) as EventV2.Payload
    const join = SessionJoin.fromParts({
      sequence: () => Effect.succeed(-1),
      session: () => Effect.succeed(undefined),
      attempt: () => Effect.succeed(undefined),
      events: {
        durable: () =>
          Stream.fromIterable([
            event(SessionEvent.Text.Progress.type, { delta: "partial" }),
            event(SessionEvent.Step.Failed.type, {
              error: { message: "connection lost", _tag: "Transport", retryable: true },
            }),
            event(SessionEvent.Completed.type, { result: "stopped" }),
          ]),
      } as unknown as EventV2.Interface,
    })

    expect(await Effect.runPromise(join.awaitCompletion({ childID: CHILD, timeoutMs: 1_000 }))).toEqual({
      completed: true,
      result: "stopped",
      generatedAnyTokens: true,
      generatedTokens: 0,
      providerErrors: [{ message: "connection lost", tag: "Transport", retryable: true, count: 1 }],
    })
  })

  it.live("wakes when the child finishes AFTER the wait began", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      yield* create(CHILD)
      const join = yield* SessionJoin.Service
      const waiting = yield* Effect.forkScoped(join.awaitCompletion({ childID: CHILD, timeoutMs: 20_000 }))
      yield* Effect.sleep("400 millis")
      yield* finish(events, CHILD, "child done")

      const outcome = yield* Fiber.join(waiting)
      expect(outcome.completed).toBe(true)
      expect(outcome.result).toContain("child done")
    }),
  )

  it.live("🔴 wakes when the child finished BEFORE the wait began — the lost wakeup", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const early = "ses_join_early" as SessionSchema.ID
      yield* create(early)
      yield* finish(events, early, "finished early")
      yield* Effect.sleep("300 millis")

      const outcome = yield* (yield* SessionJoin.Service).awaitCompletion({ childID: early, timeoutMs: 8_000 })
      expect(outcome.completed).toBe(true)
      expect(outcome.result).toContain("finished early")
    }),
  )

  it.live("two waiters on ONE child both wake — no starved join", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const shared = "ses_join_shared" as SessionSchema.ID
      yield* create(shared)
      const join = yield* SessionJoin.Service
      const first = yield* Effect.forkScoped(join.awaitCompletion({ childID: shared, timeoutMs: 20_000 }))
      const second = yield* Effect.forkScoped(join.awaitCompletion({ childID: shared, timeoutMs: 20_000 }))
      yield* Effect.sleep("400 millis")
      yield* finish(events, shared, "shared")

      const outcomes = [yield* Fiber.join(first), yield* Fiber.join(second)]
      expect(outcomes.map((o) => o.completed)).toEqual([true, true])
    }),
  )

  it.live("reports tokens and provider errors observed during exactly this wait", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const observed = "ses_join_observed" as SessionSchema.ID
      yield* create(observed)
      const join = yield* SessionJoin.Service
      const waiting = yield* Effect.forkScoped(join.awaitCompletion({ childID: observed, timeoutMs: 20_000 }))
      yield* Effect.sleep("400 millis")
      const timestamp = yield* DateTime.now
      yield* events.publish(SessionEvent.Step.Ended, {
        sessionID: observed,
        timestamp,
        assistantMessageID: SessionMessage.ID.create(),
        finish: "stop",
        cost: 0,
        tokens: { input: 100, output: 12, reasoning: 5, cache: { read: 0, write: 0 } },
      } as never)
      const failure = {
        sessionID: observed,
        timestamp,
        assistantMessageID: SessionMessage.ID.create(),
        error: {
          type: "unknown",
          message: "reasoning_content is required",
          _tag: "InvalidRequest",
          retryable: false,
          status: 400,
        },
      }
      yield* events.publish(SessionEvent.Step.Failed, failure as never)
      yield* events.publish(SessionEvent.Step.Failed, {
        ...failure,
        assistantMessageID: SessionMessage.ID.create(),
      } as never)
      yield* finish(events, observed, "done")

      expect(yield* Fiber.join(waiting)).toEqual({
        completed: true,
        result: "done",
        generatedAnyTokens: true,
        generatedTokens: 17,
        providerErrors: [
          {
            message: "reasoning_content is required",
            tag: "InvalidRequest",
            retryable: false,
            status: 400,
            count: 2,
          },
        ],
      })
    }),
  )

  it.live("a child that never finishes TIMES OUT with an answer, and does not hang", () =>
    Effect.gen(function* () {
      const outcome = yield* (yield* SessionJoin.Service).awaitCompletion({
        childID: ABSENT,
        timeoutMs: 1_500,
      })
      expect(outcome).toEqual({
        completed: false,
        generatedAnyTokens: false,
        generatedTokens: 0,
        providerErrors: [],
      })
    }),
  )

  it.live("another session's completion does not satisfy the wait", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      yield* finish(events, SIBLING, "the other one")
      const outcome = yield* (yield* SessionJoin.Service).awaitCompletion({
        childID: "ses_join_waiting_on" as SessionSchema.ID,
        timeoutMs: 1_500,
      })
      expect(outcome).toEqual({
        completed: false,
        generatedAnyTokens: false,
        generatedTokens: 0,
        providerErrors: [],
      })
    }),
  )

  it.live("a follow-up reopens a settled child and the next wait returns the NEW result", () =>
    Effect.gen(function* () {
      const events = yield* EventV2.Service
      const { db } = yield* Database.Service
      const store = yield* SessionStore.Service
      const join = yield* SessionJoin.Service
      const reopened = "ses_join_reopened" as SessionSchema.ID
      yield* create(reopened)
      yield* finish(events, reopened, "first answer")
      expect((yield* store.get(reopened))?.result).toBe("first answer")

      yield* SessionInput.admit(db, events, {
        id: SessionMessage.ID.create(),
        sessionID: reopened,
        prompt: { text: "follow-up" },
        delivery: "queue",
      })
      expect((yield* store.get(reopened))?.result).toBeUndefined()

      const waiting = yield* Effect.forkScoped(join.awaitCompletion({ childID: reopened, timeoutMs: 20_000 }))
      yield* Effect.sleep("400 millis")
      yield* finish(events, reopened, "second answer")

      expect(yield* Fiber.join(waiting)).toEqual({
        completed: true,
        result: "second answer",
        generatedAnyTokens: false,
        generatedTokens: 0,
        providerErrors: [],
      })
      expect(yield* join.awaitCompletion({ childID: reopened, timeoutMs: 1_000 })).toEqual({
        completed: true,
        result: "second answer",
        generatedAnyTokens: false,
        generatedTokens: 0,
        providerErrors: [],
      })
    }),
  )
})

describe("awaiting a child that stopped instead of finishing", () => {
  const event = (type: string, data: Record<string, unknown>) => ({ type, data }) as EventV2.Payload
  const silent = () => Stream.never as Stream.Stream<EventV2.Payload>

  it.live("🔴 a worker the user stopped ends the wait at once, naming the state", () =>
    Effect.gen(function* () {
      const attempts = yield* SessionExecutionAttempt.Service
      const stopped = "ses_join_stopped" as SessionSchema.ID
      yield* create(stopped)
      yield* attempts.start(stopped, "host_test")
      yield* attempts.requestInterrupt(stopped)
      expect((yield* attempts.get(stopped))?.state).toBe("interrupted")

      const outcome = yield* (yield* SessionJoin.Service).awaitCompletion({ childID: stopped, timeoutMs: 60_000 })
      expect(outcome).toEqual({
        completed: false,
        halted: "interrupted",
        generatedAnyTokens: false,
        generatedTokens: 0,
        providerErrors: [],
      })
    }),
  )

  it.live("🔴 a BUSY child is still working, and is never called dead", () =>
    Effect.gen(function* () {
      const attempts = yield* SessionExecutionAttempt.Service
      const live = "ses_join_busy" as SessionSchema.ID
      yield* create(live)
      yield* attempts.start(live, "host_test")

      const outcome = yield* (yield* SessionJoin.Service).awaitCompletion({ childID: live, timeoutMs: 1_500 })
      expect(outcome).toEqual({
        completed: false,
        generatedAnyTokens: false,
        generatedTokens: 0,
        providerErrors: [],
      })
      expect(outcome.halted).toBeUndefined()
    }),
  )

  test("🔴 a child with NO attempt row is not dead — it has not started", async () => {
    const join = SessionJoin.fromParts({
      sequence: () => Effect.succeed(-1),
      session: () => Effect.succeed(undefined),
      attempt: () => Effect.succeed(undefined),
      events: { durable: () => silent() } as unknown as EventV2.Interface,
    })
    const outcome = await Effect.runPromise(join.awaitCompletion({ childID: CHILD, timeoutMs: 700 }))
    expect(outcome.completed).toBe(false)
    expect(outcome.halted).toBeUndefined()
  })

  it.live("🔴 a completion landing in the same instant still reads as COMPLETED, not dead", () =>
    Effect.gen(function* () {
      let sessionReads = 0
      let durableReads = 0
      const join = SessionJoin.fromParts({
        sequence: () => Effect.succeed(durableReads === 0 ? 0 : 1),
        session: () => Effect.succeed(sessionReads++ === 0 ? undefined : ({ result: "in time" } as SessionSchema.Info)),
        attempt: () => Effect.succeed({ state: "settled" } as SessionExecutionAttempt.Info),
        events: {
          durable: () => {
            durableReads++
            return durableReads === 1
              ? silent()
              : Stream.fromIterable([event(SessionEvent.Completed.type, { result: "in time" })])
          },
        } as unknown as EventV2.Interface,
      })

      const outcome = yield* join.awaitCompletion({ childID: CHILD, timeoutMs: 5_000 })
      expect(outcome).toEqual({
        completed: true,
        result: "in time",
        generatedAnyTokens: false,
        generatedTokens: 0,
        providerErrors: [],
      })
    }),
  )
})

