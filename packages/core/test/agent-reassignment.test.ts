import { describe, expect } from "bun:test"
import { DateTime, Effect, Schema } from "effect"
import { eq } from "drizzle-orm"
import { AgentReassignment } from "@novaclaw/core/agent/reassignment"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { ProjectV2 } from "@novaclaw/core/project"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionMessageTable, SessionTable } from "@novaclaw/core/session/sql"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { testEffect } from "./lib/effect"


const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SessionProjector.node,
      ProjectV2.node,
      SessionStore.node,
      AgentConfigStore.node,
    ]),
  ),
)

const openChat = (db: Database.Interface["db"], id: string, agent: string) =>
  db
    .insert(SessionTable)
    .values([
      {
        id: SessionSchema.ID.make(id),
        slug: id,
        directory: process.cwd(),
        title: `${agent}'s chat`,
        version: "test",
        agent,
        time_created: 1,
        time_updated: 1,
      },
    ])
    .run()
    .pipe(Effect.orDie)

const addAssistantOutput = (db: Database.Interface["db"], sessionID: string) => {
  const created = DateTime.makeUnsafe(2)
  const encoded = Schema.encodeSync(SessionMessage.Message)(
    SessionMessage.Assistant.make({
      id: SessionMessage.ID.make("msg_output"),
      type: "assistant",
      agent: "build",
      model: { id: ModelV2.ID.make("model"), providerID: ProviderV2.ID.make("provider") },
      content: [SessionMessage.AssistantText.make({ type: "text", id: "text", text: "done" })],
      time: { created, completed: DateTime.makeUnsafe(3) },
    }),
  )
  const { id, type, ...data } = encoded
  return db
    .insert(SessionMessageTable)
    .values({
      id: SessionMessage.ID.make(id),
      session_id: SessionSchema.ID.make(sessionID),
      type,
      seq: 1,
      time_created: DateTime.toEpochMillis(created),
      data,
    })
    .run()
    .pipe(Effect.orDie)
}

const move = { agentID: "theron", from: "D:/books", to: "D:/ledger", ownScratch: false }

describe("a moved colleague is told, in its own chat", () => {
  const deps = Effect.gen(function* () {
    const { db } = yield* Database.Service
    return {
      db,
      events: yield* EventV2.Service,
      projects: yield* ProjectV2.Service,
      store: yield* SessionStore.Service,
      agentConfigs: yield* AgentConfigStore.Service,
    }
  })

  it.effect("the old chat is archived and a successor opens in the NEW folder", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* openChat(d.db, "ses_theron", "theron")

      expect(yield* AgentReassignment.deliver({ ...d, move })).toBe(true)

      const rows = yield* d.db.select().from(SessionTable).all().pipe(Effect.orDie)
      const archived = rows.filter((r) => r.id !== "ses_theron" && r.agent === "theron")
      const live = rows.filter((r) => r.agent === "theron" && r.time_archived === null)
      expect(archived).toHaveLength(1)
      expect(archived[0]?.time_archived).not.toBe(null)
      expect(live.length).toBe(1)
      expect(String(live[0]?.directory).replaceAll("\\", "/")).toBe(move.to)
      const notices = yield* d.db
        .select({ id: SessionMessageTable.id })
        .from(SessionMessageTable)
        .where(eq(SessionMessageTable.session_id, live[0]!.id))
        .all()
      expect(notices, "an empty chat gets no assignment nudge").toHaveLength(0)
    }),
  )

  it.effect("adds the folded assignment nudge only after model output exists", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* openChat(d.db, "ses_theron", "theron")
      yield* addAssistantOutput(d.db, "ses_theron")

      expect(yield* AgentReassignment.deliver({ ...d, move })).toBe(true)
      const live = yield* d.db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(eq(SessionTable.agent, "theron"))
        .all()
      const notices = yield* d.db
        .select({ type: SessionMessageTable.type, data: SessionMessageTable.data })
        .from(SessionMessageTable)
        .where(eq(SessionMessageTable.session_id, SessionSchema.ID.make("ses_theron")))
        .all()
      expect(notices).toHaveLength(1)
      expect(notices[0]).toMatchObject({ type: "synthetic", data: { text: expect.stringContaining("Your assignment changed") } })
    }),
  )

  it.effect(
    "🔴 a colleague is never left ARCHIVED WITH NO SUCCESSOR",
    Effect.gen(function* () {
      const d = yield* deps
      yield* openChat(d.db, "ses_theron", "theron")

      const brokenProjects = {
        ...d.projects,
        resolve: () => Effect.die(new Error("project store is down")),
      } as typeof d.projects
      expect(yield* AgentReassignment.deliver({ ...d, projects: brokenProjects, move })).toBe(false)

      const rows = yield* d.db.select().from(SessionTable).all().pipe(Effect.orDie)
      const live = rows.filter((r) => r.agent === "theron" && r.time_archived === null)
      expect(live.length).toBe(1)
      expect(String(live[0]?.id)).toBe("ses_theron")
    }),
  )

  it.effect("🔴 a colleague with no chat is OPENED, not skipped — the move still lands", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* d.agentConfigs.setLayers("theron", [
        Schema.decodeUnknownSync(ConfigAgent.Info)({ name: "Theron", title: "Bookkeeper", mode: "primary" }),
      ])

      expect(yield* AgentReassignment.deliver({ ...d, move })).toBe(true)

      const rows = yield* d.db.select().from(SessionTable).all().pipe(Effect.orDie)
      const live = rows.filter((r) => r.agent === "theron" && r.time_archived === null)
      expect(live).toHaveLength(1)
      expect(String(live[0]?.directory).replaceAll("\\", "/")).toBe(move.to)
    }),
  )

  it.effect("a name that is NOT on the roster is not materialised", () =>
    Effect.gen(function* () {
      const d = yield* deps
      expect(yield* AgentReassignment.deliver({ ...d, move })).toBe(false)
      const rows = yield* d.db.select().from(SessionTable).all().pipe(Effect.orDie)
      expect(rows).toHaveLength(0)
    }),
  )
})

describe("the registry between the two halves", () => {
  it.effect("announcing with nobody registered is not an error", () =>
    Effect.gen(function* () {
      yield* AgentReassignment.announce(move)
    }),
  )

  it.effect("a registered listener receives the move, and deregisters with its scope", () =>
    Effect.gen(function* () {
      const seen: string[] = []
      const { db } = yield* Database.Service
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* AgentReassignment.register((m) => Effect.sync(() => void seen.push(`${m.agentID}:${m.to}`)))
          expect(AgentReassignment.registered(db)).toBeGreaterThan(0)
          yield* AgentReassignment.announce(move)
        }),
      )
      expect(seen).toEqual(["theron:D:/ledger"])
      yield* AgentReassignment.announce(move)
      expect(seen).toEqual(["theron:D:/ledger"])
    }),
  )

  it.effect("one listener failing does not stop the others, or the write", () =>
    Effect.gen(function* () {
      const seen: string[] = []
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* AgentReassignment.register(() => Effect.die("delivery exploded"))
          yield* AgentReassignment.register((m) => Effect.sync(() => void seen.push(m.agentID)))
          yield* AgentReassignment.announce(move)
        }),
      )
      expect(seen).toEqual(["theron"])
    }),
  )
})
