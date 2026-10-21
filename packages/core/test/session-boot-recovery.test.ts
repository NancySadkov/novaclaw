import { AgentV2 } from "@novaclaw/core/agent"
import { describe, expect, test } from "bun:test"
import { DateTime, Deferred, Duration, Effect, Layer } from "effect"
import { eq } from "drizzle-orm"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { makeGlobalNode, makeLocationNode } from "@novaclaw/core/effect/app-node"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-service-map"
import { ModelV2 } from "@novaclaw/core/model"
import { ProjectV2 } from "@novaclaw/core/project"
import { ProviderV2 } from "@novaclaw/core/provider"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionBootRecovery } from "@novaclaw/core/session/boot-recovery"
import { SessionEvent } from "@novaclaw/core/session/event"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionExecutionAttempt as SessionExecutionAttemptService } from "@novaclaw/core/session/execution-attempt"
import { SessionExecutionLocal } from "@novaclaw/core/session/execution/local"
import { SessionInput } from "@novaclaw/core/session/input"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionRunner } from "@novaclaw/core/session/runner"
import * as SessionRunnerLLM from "@novaclaw/core/session/runner/llm"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SessionExecutionTable, SessionTable } from "@novaclaw/core/session/sql"
import type { SessionStore } from "@novaclaw/core/session/store"
import { SessionStore as SessionStoreService } from "@novaclaw/core/session/store"
import { it as bare, testEffect } from "./lib/effect"
import { tmpdir } from "./fixture/tmpdir"


const rootAgent = AgentV2.ID.make("build")

const PROMPT = "the prompt that was accepted before the crash"

const runs: string[] = []
const drained = new Map<string, Deferred.Deferred<void>>()
const drainOf = (sessionID: string) => {
  const existing = drained.get(sessionID)
  if (existing) return existing
  const created = Deferred.makeUnsafe<void>()
  drained.set(sessionID, created)
  return created
}

const fakeRunner = makeLocationNode({
  service: SessionRunner.Service,
  layer: Layer.succeed(
    SessionRunner.Service,
    SessionRunner.Service.of({
      run: ({ sessionID }) =>
        Effect.sync(() => {
          runs.push(sessionID)
          Deferred.doneUnsafe(drainOf(sessionID), Effect.void)
        }),
    }),
  ),
  deps: [],
})

const projects = Layer.succeed(
  ProjectV2.Service,
  ProjectV2.Service.of({
    resolve: (directory) => Effect.succeed({ id: ProjectV2.ID.global, directory }),
  }),
)

const inertExecution = makeGlobalNode({
  service: SessionExecution.Service,
  layer: SessionExecution.noopLayer,
  deps: [],
})

const instanceGraph = (replacements: LayerNode.Replacements) =>
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionProjector.node,
      SessionStoreService.node,
      SessionScheduler.node,
      SessionExecutionAttemptService.node,
      LocationServiceMap.node,
      SessionV2.node,
    ]),
    [
      [ProjectV2.node, projects],
      [SessionExecution.node, SessionExecutionLocal.node],
      [SessionRunnerLLM.node, fakeRunner],
      ...replacements,
    ],
  )

const onDisk = (file: string) =>
  makeGlobalNode({ service: Database.Service, layer: Database.layerFromPath(file), deps: [] })

const deadGraph = (file: string) =>
  instanceGraph([
    [Database.node, onDisk(file)],
    [SessionExecution.node, inertExecution],
  ])
const liveGraph = (file: string) => instanceGraph([[Database.node, onDisk(file)]])

const it = testEffect(instanceGraph([]))

const scratch = Effect.acquireRelease(
  Effect.promise(() => tmpdir()),
  (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
)

const workspace = scratch.pipe(Effect.map((tmp) => Location.Ref.make({ directory: AbsolutePath.make(tmp.path) })))

const restartFixture = scratch.pipe(
  Effect.map((tmp) => ({
    location: Location.Ref.make({ directory: AbsolutePath.make(tmp.path) }),
    database: `${tmp.path}/boot-recovery.db`,
  })),
)

const queue = (sessionID: SessionV2.ID, delivery: "queue" | "steer" = "queue") =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const events = yield* EventV2.Service
    yield* SessionInput.admit(db, events, {
      id: SessionMessage.ID.create(),
      sessionID,
      prompt: Prompt.make({ text: PROMPT }),
      delivery,
    })
  })

const ranWithin = (sessionID: string, window: Duration.Duration) =>
  Effect.race(Deferred.await(drainOf(sessionID)).pipe(Effect.as(true)), Effect.sleep(window).pipe(Effect.as(false)))

describe("a restart does not eat an accepted prompt", () => {
  bare.live(
    "a second process resumes queued input the first one never promoted",
    () =>
      Effect.gen(function* () {
        const { location, database } = yield* restartFixture

        const sessionID = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* SessionV2.Service
            const created = yield* session.create({ location, agent: rootAgent })
            yield* queue(created.id)
            return created.id
          }).pipe(Effect.provide(deadGraph(database))),
        )
        expect(runs).not.toContain(sessionID)

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* SessionV2.Service
            expect(yield* ranWithin(sessionID, Duration.seconds(15))).toBe(true)
          }).pipe(Effect.provide(liveGraph(database))),
        )
        expect(runs).toContain(sessionID)
      }),
    30_000,
  )

  bare.live(
    "NEGATIVE CONTROL: a session with no pending input is not woken by a boot",
    () =>
      Effect.gen(function* () {
        const { location, database } = yield* restartFixture
        const sessionID = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* SessionV2.Service
            return (yield* session.create({ location, agent: rootAgent })).id
          }).pipe(Effect.provide(deadGraph(database))),
        )

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* SessionV2.Service
            expect(yield* ranWithin(sessionID, Duration.seconds(3))).toBe(false)
          }).pipe(Effect.provide(liveGraph(database))),
        )
        expect(runs).not.toContain(sessionID)
      }),
    30_000,
  )
})

describe("which sessions the sweep hands back", () => {
  const record = () => {
    const woken: string[] = []
    return { woken, wake: (sessionID: SessionV2.ID) => Effect.sync(() => void woken.push(sessionID)) }
  }

  it.live("a boot snapshot never steals a prompt admitted after boot", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const store = yield* SessionStoreService.Service

      const created = yield* session.create({ location, agent: rootAgent })
      const atBoot = yield* SessionBootRecovery.abandonedSessions({ db })
      yield* queue(created.id)

      const snapshotted = record()
      yield* SessionBootRecovery.wakeAbandonedInput({
        db,
        store,
        adopt: snapshotted.wake,
        candidates: atBoot,
      })
      expect(snapshotted.woken).toEqual([])

      const immediate = record()
      yield* SessionBootRecovery.wakeAbandonedInput({ db, store, adopt: immediate.wake })
      expect(immediate.woken).toEqual([created.id])
    }),
  )

  it.live("queued input wakes; a leftover steer does not", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const store = yield* SessionStoreService.Service

      const queued = yield* session.create({ location, agent: rootAgent })
      const steered = yield* session.create({ location, agent: AgentV2.ID.make("plan") })
      yield* queue(queued.id)
      yield* queue(steered.id, "steer")

      const { woken, wake } = record()
      yield* SessionBootRecovery.wakeAbandonedInput({ db, store, adopt: wake })

      expect(woken).toContain(queued.id)
      expect(woken).not.toContain(steered.id)
    }),
  )

  it.live("input already promoted by the previous process is not run twice", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const store = yield* SessionStoreService.Service

      const promoted = yield* session.create({ location, agent: rootAgent })
      yield* queue(promoted.id)
      expect(yield* SessionInput.promoteNextQueued(db, events, promoted.id)).toBe(true)

      const { woken, wake } = record()
      yield* SessionBootRecovery.wakeAbandonedInput({ db, store, adopt: wake })
      expect(woken).not.toContain(promoted.id)
    }),
  )

  it.live("adopts a legacy settled officer with no accepted exit", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const store = yield* SessionStoreService.Service
      const unfinished = yield* session.create({ location, agent: rootAgent })
      yield* db.update(SessionTable).set({ type: "interactive" }).where(eq(SessionTable.id, unfinished.id)).run().pipe(Effect.orDie)
      yield* db.insert(SessionExecutionTable).values({
        session_id: unfinished.id,
        attempt_id: "old-settlement",
        generation: 1,
        owner_id: "old-host",
        state: "settled",
        phase: "drain",
        failure_count: 0,
        heartbeat_at: 1234,
        started_at: 1234,
        time_updated: 1234,
      }).run().pipe(Effect.orDie)
      const { woken, wake } = record()
      yield* SessionBootRecovery.wakeAbandonedInput({ db, store, adopt: wake })
      expect(woken).toContain(unfinished.id)
    }),
  )

  it.live("a settled replacement that stranded provider recovery is woken on upgrade", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const store = yield* SessionStoreService.Service

      const interrupted = yield* session.create({ location, agent: rootAgent })
      yield* db
        .insert(SessionExecutionTable)
        .values({
          session_id: interrupted.id,
          attempt_id: "provider-attempt",
          generation: 2,
          owner_id: "replacement-host",
          state: "settled",
          phase: "drain",
          failure_count: 0,
          heartbeat_at: 1234,
          provider_recovery: {
            attemptID: EventV2.ID.create(),
            assistantMessageID: SessionMessage.ID.create(),
            model: { id: ModelV2.ID.make("model"), providerID: ProviderV2.ID.make("provider") },
            startedAt: 1234,
            toolProtocol: true,
          },
          started_at: 1234,
          time_updated: 1234,
        })
        .run()
        .pipe(Effect.orDie)

      const { woken, wake } = record()
      yield* SessionBootRecovery.wakeAbandonedInput({ db, store, adopt: wake })
      expect(woken).toEqual([interrupted.id])
    }),
  )

  it.live("adopts old process-loss interruptions child-first but preserves explicit stops", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const store = yield* SessionStoreService.Service

      const officer = yield* session.create({ location, agent: rootAgent })
      const worker = yield* session.create({ location, parentID: officer.id })
      const explicitlyStopped = yield* session.create({ location, agent: AgentV2.ID.make("plan") })
      yield* db
        .insert(SessionExecutionTable)
        .values([
          {
            session_id: officer.id,
            attempt_id: "old-officer-attempt",
            generation: 1,
            owner_id: "dead-host",
            state: "interrupted",
            phase: "provider",
            failure_count: 1,
            failure_class: "before-side-effect",
            heartbeat_at: 1234,
            started_at: 1234,
            time_updated: 1234,
          },
          {
            session_id: worker.id,
            attempt_id: "old-worker-attempt",
            generation: 1,
            owner_id: "dead-host",
            state: "interrupted",
            phase: "provider",
            failure_count: 1,
            failure_class: "before-side-effect",
            heartbeat_at: 1234,
            started_at: 1234,
            time_updated: 1234,
          },
          {
            session_id: explicitlyStopped.id,
            attempt_id: "explicit-stop-attempt",
            generation: 1,
            owner_id: "old-host",
            state: "interrupted",
            phase: "drain",
            failure_count: 0,
            failure_class: "interrupt",
            heartbeat_at: 1234,
            started_at: 1234,
            time_updated: 1234,
          },
        ])
        .run()
        .pipe(Effect.orDie)

      const { woken, wake } = record()
      yield* SessionBootRecovery.wakeAbandonedInput({ db, store, adopt: wake })

      expect(woken).toEqual([worker.id, officer.id])
      expect(woken).not.toContain(explicitlyStopped.id)
    }),
  )

  it.live("a session under operator control is left alone until control comes back", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const store = yield* SessionStoreService.Service

      const handedOff = yield* session.create({ location, agent: rootAgent })
      yield* session.switchResponder({ sessionID: handedOff.id, responder: "operator" })
      yield* queue(handedOff.id)

      const { woken, wake } = record()
      yield* SessionBootRecovery.wakeAbandonedInput({ db, store, adopt: wake })
      expect(woken).not.toContain(handedOff.id)

      yield* session.switchResponder({ sessionID: handedOff.id, responder: "nova" })
      const second = record()
      yield* SessionBootRecovery.wakeAbandonedInput({ db, store, adopt: second.wake })
      expect(second.woken).toContain(handedOff.id)
    }),
  )

  it.live("an unreadable config FAILS OPEN — the prompt is resumed, not silently dropped", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service

      const created = yield* session.create({ location, agent: rootAgent })
      yield* queue(created.id)

      const broken = {
        get: () => Effect.die("config walk exploded"),
      } as unknown as SessionStore.Interface

      const { woken, wake } = record()
      yield* SessionBootRecovery.wakeAbandonedInput({ db, store: broken, adopt: wake })
      expect(woken).toContain(created.id)
    }),
  )
})

describe("the sweep is owned by the instance, not by one executor", () => {
  test("no executor implementation forks the stale-lease sweep for itself", async () => {
    const fs = await import("node:fs")
    const path = await import("node:path")
    const root = path.resolve(import.meta.dir, "..")
    for (const file of ["src/session/execution/local.ts"]) {
      const source = fs.readFileSync(path.join(root, file), "utf8")
      expect(source).not.toMatch(/attempts\s*\n?\s*\.recoverStale\(/)
      expect(source).not.toContain("attempts.recoverStale(")
    }
  })

  test("SessionV2 reaches the attempt service the sweep reclassifies through", () => {
    expect(SessionV2.node.dependencies.map((node) => node.name)).toContain("@novaclaw/v2/SessionExecutionAttempt")
  })
})

describe("a stop survives the restart", () => {
  const record = () => {
    const woken: string[] = []
    return { woken, wake: (sessionID: SessionV2.ID) => Effect.sync(() => void woken.push(sessionID)) }
  }

  const stopRow = (sessionID: SessionV2.ID, attempt: string) => ({
    session_id: sessionID,
    attempt_id: attempt,
    generation: 1,
    owner_id: "stopped-host",
    state: "interrupted" as const,
    phase: "drain" as const,
    failure_count: 0,
    failure_class: "interrupt",
    heartbeat_at: 1234,
    started_at: 1234,
    time_updated: 1234,
  })

  it.live("leftover queued input does NOT resurrect a session the user stopped", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const store = yield* SessionStoreService.Service

      const stopped = yield* session.create({ location, agent: rootAgent })
      yield* queue(stopped.id)
      yield* db.insert(SessionExecutionTable).values(stopRow(stopped.id, "stopped-attempt")).run().pipe(Effect.orDie)

      const waiting = yield* session.create({ location, agent: AgentV2.ID.make("plan") })
      yield* queue(waiting.id)

      const { woken, wake } = record()
      yield* SessionBootRecovery.wakeAbandonedInput({
        db,
        store,
        adopt: SessionBootRecovery.holdStopped({ db, adopt: wake }),
      })

      expect(woken).toContain(waiting.id)
      expect(woken).not.toContain(stopped.id)
    }),
  )

  it.live("stopping a session that is NOT running still records the stop durably", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service

      const settled = yield* session.create({ location, agent: rootAgent })
      yield* db
        .insert(SessionExecutionTable)
        .values({
          session_id: settled.id,
          attempt_id: "finished-attempt",
          generation: 1,
          owner_id: "previous-host",
          state: "settled",
          phase: "drain",
          failure_count: 0,
          heartbeat_at: 1234,
          started_at: 1234,
          time_updated: 1234,
        })
        .run()
        .pipe(Effect.orDie)

      yield* session.interrupt(settled.id)

      const rows = yield* db
        .select({ state: SessionExecutionTable.state, failureClass: SessionExecutionTable.failure_class })
        .from(SessionExecutionTable)
        .where(eq(SessionExecutionTable.session_id, settled.id))
        .all()
        .pipe(Effect.orDie)
      expect(rows).toHaveLength(1)
      expect(rows[0]!.failureClass).toBe("interrupt")
      expect(rows[0]!.state).toBe("settled")
    }),
  )
})

describe("a lease abandoned while the instance is running", () => {
  const record = () => {
    const woken: string[] = []
    return { woken, wake: (sessionID: SessionV2.ID) => Effect.sync(() => void woken.push(sessionID)) }
  }

  it.live("reconciles a lease no watchdog will ever finish, and leaves a live one alone", () =>
    Effect.gen(function* () {
      const location = yield* workspace
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const store = yield* SessionStoreService.Service
      const attempts = yield* SessionExecutionAttemptService.Service

      const abandoned = yield* session.create({ location, agent: rootAgent })
      const live = yield* session.create({ location, agent: AgentV2.ID.make("plan") })
      const stale = Date.now() - SessionBootRecovery.ABANDONED_AFTER_MS - 60_000
      const now = Date.now()
      yield* db
        .insert(SessionExecutionTable)
        .values([
          {
            session_id: abandoned.id,
            attempt_id: "abandoned-attempt",
            generation: 255,
            owner_id: "server-that-is-gone",
            state: "starting" as const,
            phase: "drain" as const,
            failure_count: 0,
            heartbeat_at: stale,
            started_at: stale,
            time_updated: stale,
          },
          {
            session_id: live.id,
            attempt_id: "live-attempt",
            generation: 1,
            owner_id: "current-host",
            state: "busy" as const,
            phase: "provider" as const,
            failure_count: 0,
            heartbeat_at: now,
            started_at: now,
            time_updated: now,
          },
        ])
        .run()
        .pipe(Effect.orDie)

      const { woken, wake } = record()
      expect(yield* SessionBootRecovery.reconcileAbandoned({ db, store, attempts, adopt: wake })).toBe(1)
      expect(woken).toEqual([abandoned.id])

      const after = yield* attempts.get(abandoned.id)
      expect(after?.state).toBe("recovering")
      expect(after?.failureCount).toBe(1)

      const untouched = yield* attempts.get(live.id)
      expect(untouched?.state).toBe("busy")
      expect(untouched?.failureCount).toBe(0)
    }),
  )
})
