import { describe, expect } from "bun:test"
import { Effect, Exit } from "effect"
import { AbsolutePath } from "@novaclaw/core/schema"
import { AgentV2 } from "@novaclaw/core/agent"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { createSessionRecord } from "@novaclaw/core/session"
import { ProjectV2 } from "@novaclaw/core/project"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionTable, TodoTable } from "@novaclaw/core/session/sql"
import { moveArchivedToHistory } from "@novaclaw/core/session/rekey"
import { EventSequenceTable, EventTable } from "@novaclaw/core/event/sql"
import { testEffect } from "./lib/effect"


const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, EventV2.node, SessionProjector.node, ProjectV2.node, SessionStore.node]),
  ),
)

const deps = Effect.gen(function* () {
  const { db } = yield* Database.Service
  return {
    db,
    events: yield* EventV2.Service,
    projects: yield* ProjectV2.Service,
    store: yield* SessionStore.Service,
  }
})

const here = () => AbsolutePath.make(process.cwd())

const seedChat = (
  db: Database.Interface["db"],
  row: { id: string; agent?: string; parent?: string; archived?: number; type?: "interactive" | "goal-oriented" },
) =>
  db
    .insert(SessionTable)
    .values([
      {
        id: SessionSchema.ID.make(row.id),
        slug: row.id,
        directory: process.cwd(),
        title: `${row.agent ?? "nobody"}'s chat`,
        version: "test",
        agent: row.agent,
        type: row.type,
        parent_id: row.parent ? SessionSchema.ID.make(row.parent) : undefined,
        time_archived: row.archived,
        time_created: 1,
        time_updated: 1,
      },
    ])
    .run()
    .pipe(Effect.orDie)

const rootsFor = (db: Database.Interface["db"], agent: string) =>
  db
    .select()
    .from(SessionTable)
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) => rows.filter((r) => r.agent === agent && !r.parent_id && r.time_archived === null)),
    )

describe("one chat per colleague", () => {
  it.effect("archived identity moves preserve references and arbitrary user content without creating a row", () =>
    Effect.gen(function* () {
      const d = yield* deps
      const oldID = SessionSchema.ID.make("ses_archive_move")
      const historyID = SessionSchema.ID.make("ses_archive_history")
      yield* seedChat(d.db, { id: oldID, agent: "archive_move", archived: 5 })
      yield* seedChat(d.db, { id: "ses_archive_child", parent: oldID })
      yield* d.db
        .insert(TodoTable)
        .values({
          session_id: oldID,
          content: "Keep this task",
          status: "pending",
          priority: "medium",
          position: 0,
          time_created: 1,
          time_updated: 1,
        })
        .run()
        .pipe(Effect.orDie)
      const content = { sessionID: oldID, info: { id: oldID }, text: `Keep ${oldID} verbatim` }
      yield* d.db.insert(EventSequenceTable).values({ aggregate_id: oldID, seq: 1 }).run().pipe(Effect.orDie)
      yield* d.db
        .insert(EventTable)
        .values({
          id: EventV2.ID.create(),
          aggregate_id: oldID,
          seq: 1,
          type: "session.created.2",
          data: { sessionID: oldID, info: { id: oldID, metadata: content }, openingPrompt: content },
        })
        .run()
        .pipe(Effect.orDie)
      expect(yield* moveArchivedToHistory(d.db, oldID, historyID)).toBe(true)
      const rows = yield* d.db.select().from(SessionTable).all().pipe(Effect.orDie)
      expect(rows).toHaveLength(2)
      expect(rows.find((row) => row.id === oldID)).toBeUndefined()
      expect(rows.find((row) => row.id === "ses_archive_child")?.parent_id).toBe(historyID)
      const todo = yield* d.db.select().from(TodoTable).get().pipe(Effect.orDie)
      expect(todo?.session_id).toBe(historyID)
      expect(todo?.content).toBe("Keep this task")
      const event = yield* d.db.select().from(EventTable).get().pipe(Effect.orDie)
      expect(event?.aggregate_id).toBe(historyID)
      expect(event?.data).toEqual({
        sessionID: historyID,
        info: { id: historyID, metadata: content },
        openingPrompt: content,
      })
    }),
  )

  it.effect("a live session cannot be moved through the archived-history seam", () =>
    Effect.gen(function* () {
      const d = yield* deps
      const liveID = SessionSchema.ID.make("ses_live_move")
      yield* seedChat(d.db, { id: liveID, agent: "live_move" })
      expect(yield* moveArchivedToHistory(d.db, liveID, SessionSchema.ID.make("ses_live_history"))).toBe(false)
      const rows = yield* d.db.select().from(SessionTable).all().pipe(Effect.orDie)
      expect(rows.map((row) => row.id)).toEqual([liveID])
    }),
  )

  it.effect("a second create for the same colleague returns the chat it already has", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* seedChat(d.db, { id: "ses_theron", agent: "theron" })

      const created = yield* createSessionRecord(d, { agent: "theron", location: { directory: here() } } as never)

      expect(String(created.id)).toBe("ses_theron")
      expect(created.type).toBe("interactive")
      const roots_theron = yield* rootsFor(d.db, "theron")
      expect(roots_theron.length).toBe(1)
    }),
  )

  it.effect("a new colleague is born interactive, and an explicit unattended choice is what stands out", () =>
    Effect.gen(function* () {
      const d = yield* deps
      const byDefault = yield* createSessionRecord(d, {
        agent: "eris",
        location: { directory: here() },
      } as never)
      const autonomous = yield* createSessionRecord(d, {
        agent: "selene",
        type: "goal-oriented",
        location: { directory: here() },
      } as never)

      expect(byDefault.type).toBe("interactive")
      expect(autonomous.type).toBe("goal-oriented")
    }),
  )

  it.effect("governing does not get an exemption — two Novas would be two authorities", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* seedChat(d.db, { id: "ses_nova", agent: "nova" })

      const created = yield* createSessionRecord(d, { agent: "nova", location: { directory: here() } } as never)

      expect(String(created.id)).toBe("ses_nova")
      const roots_nova = yield* rootsFor(d.db, "nova")
      expect(roots_nova.length).toBe(1)
    }),
  )

  it.effect("an ARCHIVED chat does not block its successor — that is what Clear chat does", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* seedChat(d.db, { id: "ses_old", agent: "spectre", archived: 5 })

      const created = yield* createSessionRecord(d, { agent: "spectre", location: { directory: here() } } as never)

      expect(String(created.id)).not.toBe("ses_old")
      const roots_spectre = yield* rootsFor(d.db, "spectre")
      expect(roots_spectre.length).toBe(1)
    }),
  )

  it.effect("a returning name does not open into its predecessor's chat", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* seedChat(d.db, { id: "ses_wraith", agent: "wraith", archived: 5 })

      const created = yield* createSessionRecord(d, { agent: "wraith", location: { directory: here() } } as never)

      expect(String(created.id)).toBe("ses_wraith")
      expect(created.time.archived).toBeUndefined()
      const roots = yield* rootsFor(d.db, "wraith")
      expect(roots.length).toBe(1)
      const history = yield* d.db
        .select({ id: SessionTable.id, archived: SessionTable.time_archived })
        .from(SessionTable)
        .all()
        .pipe(Effect.orDie)
      expect(history.some((row) => row.id !== "ses_wraith" && row.archived === 5)).toBe(true)
    }),
  )

  it.effect("a colleague's chat carries the COLLEAGUE's id", () =>
    Effect.gen(function* () {
      const d = yield* deps
      const created = yield* createSessionRecord(d, { agent: "vesper", location: { directory: here() } } as never)

      expect(String(created.id)).toBe("ses_vesper")
    }),
  )

  it.effect("retired internal roles can never be colleagues", () =>
    Effect.gen(function* () {
      const d = yield* deps
      for (const id of AgentV2.RETIRED_ROLE_IDS) {
        expect(AgentV2.isColleague({ id, mode: "primary", hidden: false })).toBe(false)
        const result = yield* createSessionRecord(d, { agent: id, location: { directory: here() } } as never).pipe(Effect.exit)
        expect(Exit.isFailure(result)).toBe(true)
      }
    }),
  )

  it.effect("a CHILD needs no agent of its own — it hangs off one that has an owner", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* seedChat(d.db, { id: "ses_officer2", agent: "vela" })
      const child = yield* createSessionRecord(d, {
        parentID: "ses_officer2",
        location: { directory: here() },
      } as never)
      expect(String(child.parentID)).toBe("ses_officer2")
    }),
  )

  it.effect("a SUB-AGENT is not collapsed into its officer's chat", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* seedChat(d.db, { id: "ses_officer", agent: "theron" })

      const child = yield* createSessionRecord(d, {
        agent: "theron",
        parentID: SessionSchema.ID.make("ses_officer"),
        location: { directory: here() },
      } as never)

      expect(String(child.id)).not.toBe("ses_officer")
      expect(String(child.parentID)).toBe("ses_officer")
    }),
  )

  it.effect("a RETIRED id is under the one-chat rule too - the exemption had no referent left", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* seedChat(d.db, { id: "ses_build_1", agent: "build" })

      const refused = yield* Effect.exit(
        createSessionRecord(d, { agent: "build", location: { directory: here() } } as never),
      )
      expect(Exit.isFailure(refused), "a second live root was minted for a retired id").toBe(true)
      expect((yield* rootsFor(d.db, "build")).length).toBe(1)
      yield* seedChat(d.db, { id: "ses_theron", agent: "theron" })
      const again = yield* createSessionRecord(d, { agent: "theron", location: { directory: here() } } as never)
      expect(String(again.id)).toBe("ses_theron")
      expect((yield* rootsFor(d.db, "theron")).length).toBe(1)
    }),
  )

  it.effect("a fork branches a colleague's chat WITHOUT becoming a second chat for them", () =>
    Effect.gen(function* () {
      const d = yield* deps
      yield* seedChat(d.db, { id: "ses_theron", agent: "theron" })

      const branch = yield* createSessionRecord(d, {
        title: "fork of Theron's chat",
        parentID: "ses_theron",
        agent: "theron",
        location: { directory: here() },
      } as never)

      expect(String(branch.id)).not.toBe("ses_theron")
      expect(String(branch.parentID)).toBe("ses_theron")
      expect((yield* rootsFor(d.db, "theron")).length).toBe(1)
    }),
  )

  it.effect("🔴 an anonymous ROOT is refused outright — there is no chat belonging to nobody", () =>
    Effect.gen(function* () {
      const d = yield* deps
      const refused = yield* createSessionRecord(d, {
        title: "a chat belonging to nobody",
        location: { directory: here() },
      } as never).pipe(Effect.flip)

      expect(refused._tag).toBe("Session.OwnerRequiredError")
    }),
  )
})
