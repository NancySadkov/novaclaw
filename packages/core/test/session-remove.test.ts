import { JhController } from "@novaclaw/core/jh/controller"
import { AgentV2 } from "@novaclaw/core/agent"
import { describe, expect } from "bun:test"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { eq, sql } from "drizzle-orm"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import type { JhEngine } from "@novaclaw/core/jh/engine"
import { JhStore } from "@novaclaw/core/jh/store"
import { JhTree } from "@novaclaw/core/jh/tree"
import { Location } from "@novaclaw/core/location"
import { ProjectV2 } from "@novaclaw/core/project"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SessionComponentTable, SessionTable } from "@novaclaw/core/session/sql"
import { SessionStore } from "@novaclaw/core/session/store"
import { Restraint } from "@novaclaw/core/visceral/restraint"
import { Senses } from "@novaclaw/core/visceral/senses"
import { testEffect } from "./lib/effect"


const rootAgent = AgentV2.ID.make("build")

const projects = Layer.succeed(
  ProjectV2.Service,
  ProjectV2.Service.of({
    resolve: (directory) => Effect.succeed({ id: ProjectV2.ID.global, directory }),
  }),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionProjector.node,
      SessionStore.node,
      SessionScheduler.node,
      SessionV2.node,
    ]),
    [
      [ProjectV2.node, projects],
      [SessionExecution.node, SessionExecution.noopLayer],
    ],
  ),
)
const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })

const schedulerKnows = (devices: readonly SessionScheduler.DeviceSnapshot[], sessionID: string) =>
  devices.some((device) => device.queue.includes(sessionID) || device.inFlightHoldMs[sessionID] !== undefined ||
    device.inFlightInteractive.includes(sessionID) ||
    device.inFlightBatch.includes(sessionID))

describe("removeSessionRecord — scheduler eviction", () => {
  it.effect("clearing a chat removes both its memo shadow and materialised prompt", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const created = yield* session.create({ location, agent: rootAgent })
      yield* db.insert(SessionComponentTable).values([
        {
          session_id: created.id,
          kind: "durable",
          component_id: "project",
          schema_version: 1,
          lifetime: "entity",
          value: { name: "Project", value: "/old" },
          time_created: 1,
          time_updated: 1,
        },
        {
          session_id: created.id,
          kind: "durable_prompt",
          component_id: "singleton",
          schema_version: 1,
          lifetime: "entity",
          value: { text: "Project: /old" },
          time_created: 1,
          time_updated: 1,
        },
      ]).run()

      yield* session.remove(created.id)

      expect(yield* db.select().from(SessionComponentTable).where(eq(SessionComponentTable.session_id, created.id)).all()).toEqual([])
    }),
  )

  it.effect("clearing a held, touched chat leaves its successor free, with no touch, feeling or nudge claim carried over", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const created = yield* session.create({ location, agent: rootAgent })
      yield* Restraint.apply(db, created.id, "hold", 1)
      yield* Senses.feel(db, created.id, { source: "touch", text: "released" }, 2)
      yield* db.run(sql`INSERT INTO session_nudge_delivery (session_id, nudge_id, occurrence, fired_at) VALUES (${created.id}, 'n', 'o', 3)`)
      yield* db.run(sql`INSERT INTO session_affect (session_id, state, updated_at) VALUES (${created.id}, '{}', 4)`)

      yield* session.remove(created.id)

      expect(yield* Restraint.of(db, created.id)).toEqual(Restraint.FREE)
      expect(yield* Senses.wakes(db, created.id, 2)).toBe(false)
      for (const table of ["session_nudge_delivery", "session_affect", "session_sense", "session_restraint"])
        expect(
          (yield* db.all<{ n: number }>(sql`SELECT count(*) AS n FROM ${sql.identifier(table)} WHERE session_id = ${created.id}`))[0]?.n,
          table,
        ).toBe(0)
    }),
  )

  it.effect("SessionV2.remove drops the session from the scheduler", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const scheduler = yield* SessionScheduler.Service
      const created = yield* session.create({ location, agent: rootAgent })
      yield* scheduler.admit({ sessionID: created.id, deviceKey: "d", sessionClass: "interactive-focused" })
      expect(schedulerKnows(yield* scheduler.snapshot(), created.id)).toBe(true)

      yield* session.remove(created.id)

      const devices = yield* scheduler.snapshot()
      expect(schedulerKnows(devices, created.id)).toBe(false)
      expect(devices[0]!.inFlightInteractive).toEqual([])
    }),
  )

  it.effect("NEGATIVE CONTROL: without the injected evict the session survives removal", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const scheduler = yield* SessionScheduler.Service
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const created = yield* session.create({ location, agent: rootAgent })
      yield* scheduler.admit({ sessionID: created.id, deviceKey: "d", sessionClass: "interactive-focused" })

      yield* SessionV2.removeSessionRecord({ db, events }, created.id)

      const devices = yield* scheduler.snapshot()
      expect(schedulerKnows(devices, created.id)).toBe(true)
      expect(devices[0]!.inFlightInteractive).toEqual([created.id])
    }),
  )

  it.effect("evicts every session in the removed tree, not just the root", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const scheduler = yield* SessionScheduler.Service
      const parent = yield* session.create({ location, agent: rootAgent })
      const child = yield* session.create({ location, agent: rootAgent, parentID: parent.id })
      const grandchild = yield* session.create({ location, agent: rootAgent, parentID: child.id })
      for (const id of [parent.id, child.id, grandchild.id])
        yield* scheduler.admit({ sessionID: id, deviceKey: "d", sessionClass: "interactive-focused" })

      yield* session.remove(parent.id)

      const devices = yield* scheduler.snapshot()
      for (const id of [parent.id, child.id, grandchild.id]) expect(schedulerKnows(devices, id)).toBe(false)
      expect(devices[0]!.inFlightInteractive).toEqual([])
    }),
  )

  it.effect("removal cascades to the session's jh plans, logs and artifacts", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const created = yield* session.create({ location, agent: rootAgent })
      const other = yield* session.create({ location, agent: AgentV2.ID.make("other") })
      const state: JhEngine.State = {
        tree: JhTree.create({ goal: "g", size: "atomic", success: "ok" }),
        artifacts: [{ id: "a.c", type: "file", hash: "h", content: "int main(){}" }],
        log: [{ type: "task_started", goal: "g", seq: 0 }],
        controller: JhController.create(),
        telemetry: new Map(),
      }
      const key = `${JhStore.sessionPrefix(created.id)}msg_1`
      yield* JhStore.save(db, { id: key, goal: "g", status: "running", state, now: 1 })
      const survivor = `${JhStore.sessionPrefix(other.id)}msg_1`
      yield* JhStore.save(db, { id: survivor, goal: "g", status: "running", state, now: 1 })
      expect(yield* JhStore.load(db, key)).toBeDefined()

      yield* session.remove(created.id)

      expect(yield* JhStore.load(db, key)).toBeUndefined()
      expect(yield* JhStore.latest(db, JhStore.sessionPrefix(created.id))).toBeUndefined()
      expect(yield* JhStore.load(db, survivor)).toBeDefined()
    }),
  )

  it.effect("the injected evict sees the whole tree, deepest child first", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const parent = yield* session.create({ location, agent: rootAgent })
      const child = yield* session.create({ location, agent: rootAgent, parentID: parent.id })
      const evicted: string[] = []

      yield* SessionV2.removeSessionRecord(
        { db, events, evict: (id) => Effect.sync(() => void evicted.push(id)) },
        parent.id,
      )

      expect(evicted).toEqual([parent.id, child.id])
    }),
  )

  it.effect("the injected interrupt sees the whole tree, so clearing stops every worker", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const parent = yield* session.create({ location, agent: rootAgent })
      const child = yield* session.create({ location, agent: rootAgent, parentID: parent.id })
      const interrupted: string[] = []

      yield* SessionV2.removeSessionRecord(
        { db, events, interrupt: (id) => Effect.sync(() => void interrupted.push(String(id))) },
        parent.id,
      )

      expect(interrupted).toEqual([parent.id, child.id])
    }),
  )

  it.effect("the injected stopShells sees the whole tree with the clear reason", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const parent = yield* session.create({ location, agent: rootAgent })
      const child = yield* session.create({ location, agent: rootAgent, parentID: parent.id })
      const stopped: { ids: readonly string[]; reason: string }[] = []

      yield* SessionV2.removeSessionRecord(
        {
          db,
          events,
          stopShells: (ids, reason) =>
            Effect.sync(() => void stopped.push({ ids, reason })).pipe(Effect.as(0)),
        },
        parent.id,
      )

      expect(stopped).toEqual([
        { ids: [parent.id, child.id], reason: "The chat was cleared." },
        { ids: [child.id], reason: "The chat was cleared." },
      ])
    }),
  )

  it.effect("interrupts before eviction and deletion so a pending host publication cannot escape", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const created = yield* session.create({ location, agent: rootAgent })
      const publishGate = yield* Deferred.make<void>()
      let publications = 0
      const publisher = yield* Deferred.await(publishGate).pipe(
        Effect.andThen(
          Effect.sync(() => {
            publications++
          }),
        ),
        Effect.forkChild({ startImmediately: true }),
      )
      const order: string[] = []

      yield* SessionV2.removeSessionRecord(
        {
          db,
          events,
          interrupt: (id) =>
            Fiber.interrupt(publisher).pipe(
              Effect.tap(() => Effect.sync(() => order.push(`interrupt:${id}`))),
              Effect.asVoid,
            ),
          evict: (id) =>
            Effect.gen(function* () {
              expect(
                yield* db.select().from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(Effect.orDie),
              ).toBeDefined()
              expect(publications).toBe(0)
              order.push(`evict:${id}`)
            }),
        },
        created.id,
      )

      Deferred.doneUnsafe(publishGate, Effect.void)
      yield* Fiber.await(publisher)
      expect(publications).toBe(0)
      expect(order).toEqual([`interrupt:${created.id}`, `evict:${created.id}`])
      expect(yield* db.select().from(SessionTable).where(eq(SessionTable.id, created.id)).get()).toBeUndefined()
    }),
  )
})
