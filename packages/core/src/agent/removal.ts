export * as AgentRemoval from "./removal"

import { Effect, Layer } from "effect"
import { and, eq, isNull } from "drizzle-orm"
import { FileSystem } from "effect"
import { AgentConfigStore } from "../agent-config-store"
import { GraphRegistry } from "./graph-registry"
import { AgentScheduleTable } from "../schedule/sql"
import { Scratch } from "../scratch"
import * as AppNodePlatform from "../effect/app-node-platform"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { AgentRetire } from "./retire"
import { removeSessionRecord } from "../session"
import { SessionExecution } from "../session/execution"
import { SessionScheduler } from "../session/scheduler"
import { SessionSchema } from "../session/schema"
import { SessionTable } from "../session/sql"
import { Avatar } from "./avatar"
import { Credential } from "../credential"
import { MessengerStore } from "../messenger/store"
import { MessengerGatewayHandle } from "../messenger/gateway-handle"


type Listener = { readonly notify: (agentID: string) => Effect.Effect<void> }

const listeners = GraphRegistry.make<Listener>()

export const register = (notify: (agentID: string) => Effect.Effect<void>) => listeners.register({ notify })

export const registered = (graph?: GraphRegistry.Graph): number => listeners.entries(graph).length

export const announce = (agentID: string): Effect.Effect<void> =>
  Effect.flatMap(listeners.visible, (live) =>
    Effect.forEach(live, (listener) => listener.notify(agentID), { discard: true }),
  )

export const removeWorkers = (input: {
  readonly db: Database.Interface["db"]
  readonly events: EventV2.Interface
  readonly execution: SessionExecution.Interface
  readonly scheduler: SessionScheduler.Interface
  readonly agent: string
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    const roots = yield* input.db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(and(eq(SessionTable.agent, input.agent), isNull(SessionTable.parent_id)))
      .all()
      .pipe(Effect.orDie)

    for (const root of roots) {
      yield* Effect.uninterruptible(input.execution.interrupt(root.id))
      yield* input.scheduler.evict(root.id, "stopped")
      const children = yield* input.db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(eq(SessionTable.parent_id, root.id))
        .all()
        .pipe(Effect.orDie)
      for (const child of children)
        yield* removeSessionRecord(
          {
            db: input.db,
            events: input.events,
            interrupt: (id) => Effect.uninterruptible(input.execution.interrupt(id)),
            evict: (id) => input.scheduler.evict(id, "stopped"),
          },
          child.id,
        ).pipe(Effect.catchTag("Session.NotFoundError", () => Effect.void))
    }

    const owned = yield* input.db
      .select({ id: SessionTable.id, parentID: SessionTable.parent_id })
      .from(SessionTable)
      .where(eq(SessionTable.agent, input.agent))
      .all()
      .pipe(Effect.orDie)
    for (const worker of owned) {
      if (worker.parentID === null) continue
      yield* removeSessionRecord(
        {
          db: input.db,
          events: input.events,
          interrupt: (id) => Effect.uninterruptible(input.execution.interrupt(id)),
          evict: (id) => input.scheduler.evict(id, "stopped"),
        },
        SessionSchema.ID.make(worker.id),
      ).pipe(Effect.catchTag("Session.NotFoundError", () => Effect.void))
    }
  })

export const node = makeGlobalNode({
  name: "agent/removal",
  layer: Layer.effectDiscard(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const execution = yield* SessionExecution.Service
      const scheduler = yield* SessionScheduler.Service
      const store = yield* AgentConfigStore.Service
      const messengerStore = yield* MessengerStore.Service
      const credentials = yield* Credential.Service
      const fs = yield* FileSystem.FileSystem
      yield* AgentRetire.registerCleaner("workers", (agentID) =>
        removeWorkers({ db, events, execution, scheduler, agent: agentID }),
      )
      yield* AgentRetire.registerCleaner("schedules", (agentID) =>
        db
          .delete(AgentScheduleTable)
          .where(eq(AgentScheduleTable.agent, agentID))
          .run()
          .pipe(Effect.asVoid, Effect.orDie),
      )
      yield* AgentRetire.registerCleaner("default-agent", (agentID) =>
        Effect.gen(function* () {
          const current = yield* store.getDefault()
          if (current === agentID) yield* store.clearDefault()
        }),
      )
      yield* AgentRetire.registerCleaner("workspace", (agentID) =>
        Effect.gen(function* () {
          const [own, ...aliases] = Scratch.pathsFor(agentID)
          for (const alias of aliases) if (yield* fs.exists(alias)) yield* fs.remove(alias)
          if (own !== undefined && (yield* fs.exists(own))) yield* fs.remove(own, { recursive: true })
          Scratch.forget(agentID)
        }).pipe(Effect.orDie),
      )
      yield* AgentRetire.registerCleaner("avatar", (agentID) =>
        Effect.tryPromise(() => Avatar.remove(agentID)).pipe(Effect.orDie),
      )
      yield* AgentRetire.registerCleaner("messengers", (agentID) =>
        Effect.gen(function* () {
          const accounts = yield* messengerStore.listAccounts().pipe(Effect.orDie)
          for (const account of accounts.filter((entry) => entry.agentID === agentID)) {
            if (account.credentialID !== undefined) yield* credentials.remove(account.credentialID)
            yield* messengerStore.removeAccount(account.id)
          }
          const gateway = MessengerGatewayHandle.get()
          if (gateway !== undefined && accounts.some((entry) => entry.agentID === agentID)) yield* gateway.reload()
        }),
      )
      yield* register((agentID) =>
        AgentRetire.everything({ db, events, agent: agentID, at: Date.now() }).pipe(Effect.asVoid),
      )
    }),
  ),
  deps: [
    AgentConfigStore.node,
    Credential.node,
    AppNodePlatform.filesystem,
    Database.node,
    EventV2.node,
    MessengerStore.node,
    SessionExecution.node,
    SessionScheduler.node,
  ],
})

