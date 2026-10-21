import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Database } from "@novaclaw/core/database/database"
import { RosterChat } from "@novaclaw/core/session/roster-chat"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionTable } from "@novaclaw/core/session/sql"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node])))

const root = (input: {
  id: string
  agent: string
  created: number
  archived?: number
  parent?: string
}) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(SessionTable)
      .values([
        {
          id: SessionSchema.ID.make(input.id),
          slug: input.id,
          directory: process.cwd(),
          title: `${input.agent}'s chat`,
          version: "test",
          agent: input.agent,
          parent_id: input.parent,
          time_created: input.created,
          time_updated: input.created,
          time_archived: input.archived ?? null,
          // `parent_id` and `time_archived` are BRANDED columns, so a plain literal is not assignable
          // even though SQLite stores the values happily. The cast is on the fixture's own row, and
          // every field it covers is set explicitly above — nothing is defaulted by accident.
        } as unknown as typeof SessionTable.$inferInsert,
      ])
      .run()
      .pipe(Effect.orDie)
  })

describe("RosterChat.allRootsFor", () => {
  it.effect("returns every root of that colleague, ARCHIVED INCLUDED, newest first", () =>
    Effect.gen(function* () {
      yield* root({ id: "ses_old_filed", agent: "theron", created: 1, archived: 50 })
      yield* root({ id: "ses_live", agent: "theron", created: 2 })
      yield* root({ id: "ses_new_filed", agent: "theron", created: 3, archived: 99 })
      const { db } = yield* Database.Service
      const rows = yield* RosterChat.allRootsFor(db, "theron")
      expect(rows.map((row) => row.id)).toEqual(["ses_new_filed", "ses_live", "ses_old_filed"])
      expect(rows.find((row) => row.id === "ses_new_filed")?.archived).toBe(99)
      expect(rows.find((row) => row.id === "ses_live")?.archived).toBeNull()
      expect((yield* RosterChat.chatFor(db, "theron"))?.id).toBe("ses_live")
    }),
  )

  it.effect("never returns another colleague's chat", () =>
    Effect.gen(function* () {
      yield* root({ id: "ses_mine", agent: "theron", created: 1 })
      yield* root({ id: "ses_theirs", agent: "nova", created: 2 })
      const { db } = yield* Database.Service
      expect((yield* RosterChat.allRootsFor(db, "theron")).map((row) => row.id)).toEqual(["ses_mine"])
    }),
  )

  it.effect("never returns a sub-agent's thread", () =>
    Effect.gen(function* () {
      yield* root({ id: "ses_root", agent: "theron", created: 1 })
      yield* root({ id: "ses_thread", agent: "theron", created: 2, parent: "ses_root" })
      const { db } = yield* Database.Service
      expect((yield* RosterChat.allRootsFor(db, "theron")).map((row) => row.id)).toEqual(["ses_root"])
    }),
  )

  it.effect("is empty for a colleague with no chats, and `chatFor` agrees there is no live one", () =>
    Effect.gen(function* () {
      yield* root({ id: "ses_filed_only", agent: "theron", created: 1, archived: 5 })
      const { db } = yield* Database.Service
      expect(yield* RosterChat.allRootsFor(db, "ghost")).toEqual([])
      expect(yield* RosterChat.chatFor(db, "theron")).toBeUndefined()
      expect((yield* RosterChat.allRootsFor(db, "theron")).map((row) => row.id)).toEqual(["ses_filed_only"])
    }),
  )
})
