import { describe, expect } from "bun:test"
import { Context, Deferred, Duration, Effect, Fiber, Layer } from "effect"
import * as TestClock from "effect/testing/TestClock"
import type { LayerMap } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-service-map"
import type { LocationError, LocationServices } from "@novaclaw/core/location-services"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { SessionRecoveryDecision } from "@novaclaw/core/session/recovery-decision"
import { SessionExecutionLocal } from "@novaclaw/core/session/execution/local"
import { SessionEffectiveConfig } from "@novaclaw/core/session/effective-config"
import { EFFECTIVE_CONFIG_DEFAULTS } from "@novaclaw/core/session/config-resolve"
import { SessionRunner } from "@novaclaw/core/session/runner/index"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionTable } from "@novaclaw/core/session/sql"
import { SessionExecutionTable } from "@novaclaw/core/session/sql"
import { StopMark } from "@novaclaw/core/session/stop-mark"
import { SessionStore } from "@novaclaw/core/session/store"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node, SessionStore.node])))

const sessionID = "ses_0123456789abcdefghijklmn" as SessionSchema.ID

type Captured = { type: string; status: { type: string }; directory: string | undefined }

const harness = (input: {
  run: (setResult: (value: string) => void, sessionID: SessionSchema.ID) => Effect.Effect<void, never>
  settle?: SessionExecutionAttempt.Interface["settle"]
  recoverFailure?: SessionExecutionAttempt.Interface["recoverFailure"]
  owns?: SessionExecutionAttempt.Interface["owns"]
  children?: Readonly<Record<string, ReadonlyArray<SessionSchema.ID>>>
  officer?: AgentV2.Info
  sessionType?: string
}) =>
  Effect.gen(function* () {
    const ref = Location.Ref.make({ directory: AbsolutePath.make(process.cwd()) })
    let result: string | undefined
    const record = () =>
      ({
        id: sessionID,
        location: ref,
        result,
        ...(input.officer === undefined ? {} : { agent: input.officer.id }),
        ...(input.sessionType === undefined ? {} : { type: input.sessionType }),
      }) as unknown as SessionSchema.Info

    const storeLayer = Layer.succeed(SessionStore.Service, {
      get: () => Effect.succeed(record()),
      children: (id: SessionSchema.ID) => Effect.succeed(input.children?.[id] ?? []),
    } as unknown as SessionStore.Interface)
    const locatedLayer = Layer.mergeAll(
      Layer.succeed(
        SessionRunner.Service,
        SessionRunner.Service.of({ run: ({ sessionID: id }) => input.run((value) => (result = value), id) }),
      ),
      Layer.succeed(Location.Service, Location.Service.of(location(ref))),
    ) as unknown as Layer.Layer<LocationServices, LocationError>
    const mapLayer = Layer.succeed(LocationServiceMap.Service, {
      get: () => locatedLayer,
    } as unknown as LayerMap.LayerMap<Location.Ref, LocationServices, LocationError>)
    const attemptLayer = Layer.succeed(
      SessionExecutionAttempt.Service,
      SessionExecutionAttempt.Service.of({
        start: (id, ownerID) => Effect.succeed({ sessionID: id, ownerID, attemptID: "exe_test", generation: 1 }),
        heartbeat: () => Effect.void,
        advance: () => Effect.void,
        toolDispatched: () => Effect.void,
        toolSettled: () => Effect.void,
        providerStarted: () => Effect.void,
        providerToolProtocol: () => Effect.void,
        providerSettled: () => Effect.void,
        servedBy: () => Effect.void,
        providerRecovery: () => Effect.succeed(undefined),
        settle: input.settle ?? (() => Effect.succeed("committed" as const)),
        requestInterrupt: () => Effect.void,
        recoverFailure: input.recoverFailure ?? (() => Effect.succeed({ outcome: "superseded" as const })),
        get: () => Effect.succeed({ failureCount: 1 } as SessionExecutionAttempt.Info),
        list: () => Effect.succeed([]),
        authorizeRetry: () => Effect.void,
        owns: input.owns ?? (() => Effect.succeed(true)),
        recoverStale: () => Effect.succeed([]),
      }),
    )

    const events = yield* EventV2.Service
    const captured: Captured[] = []
    const unsubscribe = yield* events.listen((event) =>
      Effect.sync(() => {
        if (event.type !== "session.status") return
        const data = event.data as { status: { type: string } }
        captured.push({ type: event.type, status: data.status, directory: event.location?.directory })
      }),
    )
    yield* Effect.addFinalizer(() => unsubscribe)

    const execLayer = SessionExecutionLocal.layer.pipe(
      Layer.provide(storeLayer),
      Layer.provide(mapLayer),
      Layer.provide(attemptLayer),
      Layer.provide(Layer.succeed(SessionEffectiveConfig.Service, SessionEffectiveConfig.Service.of({
        resolve: () => Effect.succeed(EFFECTIVE_CONFIG_DEFAULTS),
        resolution: () => Effect.die("unused"),
      }))),
      Layer.provide(
        Layer.succeed(AgentConfigStore.Service, {
          agents: () => {
            if (input.officer === undefined) return Effect.succeed({})
            const { id, ...layer } = input.officer as unknown as Record<string, unknown>
            return Effect.succeed({ [String(id)]: [layer] })
          },
        } as unknown as AgentConfigStore.Interface),
      ),
      Layer.provide(Layer.succeed(EventV2.Service, events)),
      Layer.provide(Layer.succeed(Database.Service, yield* Database.Service)),
    )
    const ctx = yield* Layer.build(execLayer)
    return { exec: Context.get(ctx, SessionExecution.Service), captured, directory: ref.directory }
  })

describe("SessionExecutionLocal status lifecycle", () => {
  it.effect("the store exposes direct children without folding grandchildren into the query", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const parent = SessionSchema.ID.make("ses_store_parent")
      const child = SessionSchema.ID.make("ses_store_child")
      const grandchild = SessionSchema.ID.make("ses_store_grandchild")
      yield* db
        .insert(SessionTable)
        .values([
          { id: parent, slug: "parent", directory: "/project", title: "parent", version: "test" },
          { id: child, slug: "child", directory: "/project", title: "child", version: "test", parent_id: parent },
          {
            id: grandchild,
            slug: "grandchild",
            directory: "/project",
            title: "grandchild",
            version: "test",
            parent_id: child,
          },
        ])
        .run()
        .pipe(Effect.orDie)

      const store = yield* SessionStore.Service
      expect(yield* store.children(parent)).toEqual([child])
      expect(yield* store.children(child)).toEqual([grandchild])
    }),
  )

  it.effect("publishes busy then idle around a successful drain, location-stamped", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({ run: () => Effect.void })
        yield* h.exec.resume(sessionID)
        expect(h.captured.map((c) => c.status.type)).toEqual(["busy", "idle"])
        for (const item of h.captured) expect(item.directory).toBe(h.directory)
      }),
    ),
  )

  it.effect("a person's stop holds every wake until an explicit resume clears it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        const now = Date.now()
        yield* db
          .insert(SessionTable)
          .values({ id: sessionID, slug: "stopped", directory: "/project", title: "stopped", version: "test" })
          .run()
          .pipe(Effect.orDie)
        yield* db
          .insert(SessionExecutionTable)
          .values({
            session_id: sessionID,
            attempt_id: "exe_stopped",
            generation: 1,
            owner_id: "host",
            state: "interrupted",
            phase: "provider",
            failure_class: "interrupt",
            failure_count: 0,
            heartbeat_at: now,
            started_at: now,
            time_updated: now,
          })
          .run()
          .pipe(Effect.orDie)
        let runs = 0
        const h = yield* harness({
          run: () =>
            Effect.sync(() => {
              runs += 1
            }),
        })
        yield* h.exec.wake(sessionID)
        yield* Effect.yieldNow
        yield* Effect.yieldNow
        expect(runs, "a message wake is held while the person's stop stands").toBe(0)
        yield* StopMark.clear(db, sessionID)
        yield* h.exec.resume(sessionID)
        expect(runs).toBe(1)
      }),
    ),
  )

  it.effect(
    "a runner defect recovers instead of becoming a terminal failure",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let runs = 0
          let recoveries = 0
          const h = yield* harness({
            run: () => (++runs === 1 ? Effect.die("boom") : Effect.void),
            recoverFailure: () =>
              Effect.sync(() => {
                recoveries++
                return {
                  outcome: "recovered" as const,
                  decision: SessionRecoveryDecision.decide({ phase: "provider", checkpointed: false, failureCount: 1 }),
                }
              }),
          })
          const run = yield* h.exec.resume(sessionID).pipe(Effect.forkChild)
          yield* Effect.yieldNow
          yield* TestClock.adjust(Duration.seconds(2))
          yield* Fiber.join(run)
          expect(runs).toBe(2)
          expect(recoveries).toBe(1)
          expect(h.captured.map((c) => c.status.type)).toEqual(["busy", "retry", "idle"])
        }),
      ),
    10_000,
  )

  it.effect("a superseded failure cannot publish idle over its replacement", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({
          run: () => Effect.die("boom"),
          recoverFailure: () => Effect.succeed({ outcome: "superseded" as const }),
          owns: () => Effect.succeed(false),
        })
        yield* h.exec.resume(sessionID)
        expect(h.captured.map((c) => c.status.type)).toEqual(["busy"])
      }),
    ),
  )

  it.effect("re-drives a successful drain when the ledger still owns provider recovery", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let runs = 0
        let settlements = 0
        const h = yield* harness({
          run: () => Effect.sync(() => void runs++),
          settle: () =>
            Effect.sync(() => (settlements++ === 0 ? ("recovery-pending" as const) : ("committed" as const))),
        })
        yield* h.exec.resume(sessionID)
        expect(runs).toBe(2)
        expect(settlements).toBe(2)
        expect(h.captured.map((c) => c.status.type)).toEqual(["busy", "idle"])
      }),
    ),
  )

  it.effect("does not stomp the terminal exited state after exit(result)", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* harness({ run: (setResult) => Effect.sync(() => setResult("done")) })
        yield* h.exec.resume(sessionID)
        expect(h.captured.map((c) => c.status.type)).toEqual(["busy", "exited"])
      }),
    ),
  )

  it.effect("stopping a session reaps its complete descendant tree and leaves unrelated work alone", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const child = SessionSchema.ID.make("ses_child")
        const grandchild = SessionSchema.ID.make("ses_grandchild")
        const sibling = SessionSchema.ID.make("ses_sibling")
        const unrelated = SessionSchema.ID.make("ses_unrelated")
        const started = yield* Deferred.make<void>()
        const running = new Set<SessionSchema.ID>()
        const interrupted: SessionSchema.ID[] = []
        const h = yield* harness({
          children: {
            [sessionID]: [child, sibling],
            [child]: [grandchild],
            [grandchild]: [sessionID],
          },
          run: (_setResult, id) =>
            Effect.sync(() => {
              running.add(id)
              return running.size
            }).pipe(
              Effect.flatMap((size) => (size === 5 ? Deferred.succeed(started, undefined) : Effect.void)),
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  running.delete(id)
                  interrupted.push(id)
                }),
              ),
            ),
        })

        yield* Effect.forEach([sessionID, child, grandchild, sibling, unrelated], h.exec.wake, {
          discard: true,
        })
        yield* Deferred.await(started)

        yield* h.exec.interrupt(sessionID)

        expect(new Set(interrupted)).toEqual(new Set([sessionID, child, grandchild, sibling]))
        expect(Array.from(yield* h.exec.active)).toEqual([unrelated])
        yield* h.exec.interrupt(unrelated)
      }),
    ),
  )

  const quietOfficer = (exitReminders: boolean | undefined) =>
    ({
      id: AgentV2.ID.make("quiet"),
      mode: "primary",
      kind: "agent",
      operationMode: "interactive",
      ...(exitReminders === undefined ? {} : { exitReminders }),
    }) as unknown as AgentV2.Info

  const settledKinds = (officer: AgentV2.Info, sessionType: string) =>
    Effect.gen(function* () {
      const kinds: string[] = []
      let runs = 0
      const h = yield* harness({
        run: () => Effect.sync(() => void runs++),
        settle: (_lease, kind) =>
          Effect.sync(() => {
            kinds.push(kind)
            return "committed" as const
          }),
        officer,
        sessionType,
      })
      yield* h.exec.resume(sessionID)
      return { kinds, runs, statuses: h.captured.map((c) => c.status.type) }
    })

  it.effect("an interactive officer that opted out of exit reminders settles its turn as a reply, once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const outcome = yield* settledKinds(quietOfficer(false), "interactive")
        expect(outcome).toEqual({ kinds: ["chat-reply"], runs: 1, statuses: ["busy", "idle"] })
      }),
    ),
  )

  it.effect("an interactive officer with exit reminders on still owes an accepted exit", () =>
    Effect.scoped(
      Effect.gen(function* () {
        expect((yield* settledKinds(quietOfficer(true), "interactive")).kinds).toEqual(["accepted-exit"])
      }),
    ),
  )

  it.effect("exit reminders default to on", () =>
    Effect.scoped(
      Effect.gen(function* () {
        expect((yield* settledKinds(quietOfficer(undefined), "interactive")).kinds).toEqual(["accepted-exit"])
      }),
    ),
  )

  it.effect("🔴 the opt-out never releases a delegated worker from exit", () =>
    Effect.scoped(
      Effect.gen(function* () {
        expect((yield* settledKinds(quietOfficer(false), "sub-agent")).kinds).toEqual(["accepted-exit"])
      }),
    ),
  )
})
