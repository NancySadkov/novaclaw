import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { ColleagueStall } from "@novaclaw/core/session/colleague-stall"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionInputTable, SessionTable } from "@novaclaw/core/session/sql"
import { SessionMessageTable } from "@novaclaw/core/session/sql"
import { SessionInput } from "@novaclaw/core/session/input"
import { Database } from "@novaclaw/core/database/database"
import { AgentConfigTable } from "@novaclaw/core/agent-config/sql"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node, SessionProjector.node])))

const ARIS = "ses_aris" as SessionSchema.ID
const THERON = "ses_theron" as SessionSchema.ID
const HOUR = 60 * 60_000

const chat = (db: Database.Interface["db"], id: SessionSchema.ID, agent: string) =>
  db
    .insert(SessionTable)
    .values([
      {
        id,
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

const landed = (
  db: Database.Interface["db"],
  session: SessionSchema.ID,
  from: string,
  at: number,
  announce?: boolean,
) =>
  db
    .insert(SessionInputTable)
    .values([
      {
        id: `msg_in_${from}_${session}_${at}`,
        session_id: session,
        prompt: {
          text: "the ledger?",
          files: [],
          agents: [],
          origin: { via: "agent", relation: "peer", label: from, ...(announce ? { announce: true } : {}) },
        },
        delivery: "queue",
        admitted_seq: at,
        time_created: at,
      } as never,
    ])
    .run()
    .pipe(Effect.orDie)

const noticesIn = (db: Database.Interface["db"], session: SessionSchema.ID) =>
  db
    .select({ id: SessionInputTable.id, prompt: SessionInputTable.prompt })
    .from(SessionInputTable)
    .where(eq(SessionInputTable.session_id, session))
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) => rows.filter((row) => String(row.id).startsWith("msg_stall_"))),
    )

const twoChats = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* chat(db, ARIS, "aris")
  yield* chat(db, THERON, "theron")
  return { db, events: yield* EventV2.Service }
})

describe("the stall sweep", () => {
  it.effect(
    "the officer can disable unanswered-message reminders without affecting other officers",
    Effect.gen(function* () {
      const { db, events } = yield* twoChats
      yield* db.insert(AgentConfigTable).values({
        name: "aris",
        layers: [{ unansweredMessageNudges: false }] as never,
      }).run().pipe(Effect.orDie)
      const now = 10 * HOUR
      yield* landed(db, THERON, "aris", now - 2 * HOUR)
      expect(yield* ColleagueStall.sweep(db, events, now)).toBe(0)
      expect(yield* noticesIn(db, ARIS)).toEqual([])
    }),
  )
  it.effect(
    "🔴 an unanswered ask produces EXACTLY ONE notice, however often the sweep runs",
    Effect.gen(function* () {
      const { db, events } = yield* twoChats
      const now = 10 * HOUR
      yield* landed(db, THERON, "aris", now - 2 * HOUR)

      const first = yield* ColleagueStall.sweep(db, events, now)
      const second = yield* ColleagueStall.sweep(db, events, now)

      expect(first).toBe(1)
      expect(second).toBe(0)
      const notices = yield* noticesIn(db, ARIS)
      expect(notices.length).toBe(1)
      expect(JSON.stringify(notices[0]!.prompt)).toContain("theron")
      expect((notices[0]!.prompt as { text: string }).text).not.toStartWith("[Automated NovaClaw check")
      expect(yield* SessionInput.promoteNextQueued(db, events, ARIS)).toBe(true)
      const projected = yield* db.select({ type: SessionMessageTable.type })
        .from(SessionMessageTable).where(eq(SessionMessageTable.id, notices[0]!.id)).get().pipe(Effect.orDie)
      expect(projected?.type).toBe("synthetic")
    }),
  )

  it.effect(
    "🔴 a moving anchor does NOT re-notice, and an ANSWER never re-arms the pair",
    Effect.gen(function* () {
      const { db, events } = yield* twoChats
      const now = 10 * HOUR
      yield* landed(db, THERON, "aris", now - 2 * HOUR)
      expect(yield* ColleagueStall.sweep(db, events, now)).toBe(1)
      yield* landed(db, THERON, "aris", now - HOUR)
      expect(yield* ColleagueStall.sweep(db, events, now)).toBe(0)
      expect((yield* noticesIn(db, ARIS)).length).toBe(1)

      yield* landed(db, ARIS, "theron", now + HOUR)
      expect(yield* ColleagueStall.sweep(db, events, now + 2 * HOUR)).toBe(0)
      expect((yield* noticesIn(db, ARIS)).length).toBe(1)
      yield* landed(db, THERON, "aris", now + 3 * HOUR)
      expect(yield* ColleagueStall.sweep(db, events, now + 4 * HOUR)).toBe(0)
      expect((yield* noticesIn(db, ARIS)).length).toBe(1)
    }),
  )

  it.effect(
    "🔴 CLEAR CHAT (the product's own path) takes the notice with the chat, and tells the successor nothing",
    Effect.gen(function* () {
      const { db, events } = yield* twoChats
      const now = 10 * HOUR
      yield* landed(db, THERON, "aris", now - 2 * HOUR)
      expect(yield* ColleagueStall.sweep(db, events, now)).toBe(1)
      expect((yield* noticesIn(db, ARIS)).length).toBe(1)

      yield* db.delete(SessionTable).where(eq(SessionTable.id, ARIS)).run().pipe(Effect.orDie)
      const orphans = yield* db
        .select({ id: SessionInputTable.id })
        .from(SessionInputTable)
        .where(eq(SessionInputTable.session_id, ARIS))
        .all()
        .pipe(Effect.orDie)
      expect(orphans.length).toBe(0)

      const FRESH = "ses_aris_2" as SessionSchema.ID
      yield* db
        .insert(SessionTable)
        .values({
          id: FRESH,
          slug: FRESH,
          directory: process.cwd(),
          title: "aris's chat",
          version: "test",
          agent: "aris",
          time_created: now + 1,
          time_updated: now + 1,
        })
        .run()
        .pipe(Effect.orDie)

      expect(yield* ColleagueStall.sweep(db, events, now + 2 * HOUR)).toBe(0)
      expect((yield* noticesIn(db, FRESH)).length).toBe(0)

      yield* landed(db, THERON, "aris", now + 3 * HOUR)
      expect(yield* ColleagueStall.sweep(db, events, now + 4 * HOUR)).toBe(1)
      expect((yield* noticesIn(db, FRESH)).length).toBe(1)
    }),
  )

  it.effect(
    "🔴 an ARCHIVED chat drops the notice it never read — the other door, which keeps its rows",
    Effect.gen(function* () {
      const { db, events } = yield* twoChats
      const now = 10 * HOUR
      yield* landed(db, THERON, "aris", now - 2 * HOUR)
      expect(yield* ColleagueStall.sweep(db, events, now)).toBe(1)
      expect((yield* noticesIn(db, ARIS)).length).toBe(1)

      expect(yield* ColleagueStall.clearPending(db, ARIS)).toBe(1)
      expect((yield* noticesIn(db, ARIS)).length).toBe(0)
    }),
  )

  it.effect(
    "🔴 a notice the agent already READ is never deleted — that is the memory",
    Effect.gen(function* () {
      const { db, events } = yield* twoChats
      const now = 10 * HOUR
      yield* landed(db, THERON, "aris", now - 2 * HOUR)
      expect(yield* ColleagueStall.sweep(db, events, now)).toBe(1)
      yield* db
        .update(SessionInputTable)
        .set({ promoted_seq: 1 })
        .where(eq(SessionInputTable.id, SessionMessage.ID.make("msg_stall_aris_theron")))
        .run()
        .pipe(Effect.orDie)

      expect(yield* ColleagueStall.clearPending(db, ARIS)).toBe(0)
      expect((yield* noticesIn(db, ARIS)).length).toBe(1)
      yield* landed(db, ARIS, "theron", now + HOUR)
      yield* landed(db, THERON, "aris", now + 2 * HOUR)
      expect(yield* ColleagueStall.sweep(db, events, now + 3 * HOUR)).toBe(0)
      expect((yield* noticesIn(db, ARIS)).length).toBe(1)
    }),
  )

  it.effect(
    "🔴 an ANNOUNCE copy in the database produces no notice — through the real query",
    Effect.gen(function* () {
      const { db, events } = yield* twoChats
      const now = 10 * HOUR
      yield* landed(db, THERON, "aris", now - 2 * HOUR, true)

      expect(yield* ColleagueStall.sweep(db, events, now)).toBe(0)
      expect((yield* noticesIn(db, ARIS)).length).toBe(0)
    }),
  )

  it.effect(
    "a normal ask→answer round trip produces NONE",
    Effect.gen(function* () {
      const { db, events } = yield* twoChats
      const now = 10 * HOUR
      yield* landed(db, THERON, "aris", now - 2 * HOUR)
      yield* landed(db, ARIS, "theron", now - 1 * HOUR)

      expect(yield* ColleagueStall.sweep(db, events, now)).toBe(0)
      expect((yield* noticesIn(db, ARIS)).length).toBe(0)
    }),
  )

  it.effect(
    "a FRESH ask is left alone",
    Effect.gen(function* () {
      const { db, events } = yield* twoChats
      const now = 10 * HOUR
      yield* landed(db, THERON, "aris", now - 60_000)
      expect(yield* ColleagueStall.sweep(db, events, now)).toBe(0)
    }),
  )

  it.effect(
    "⚠️ the notice carries NO peer origin — it is the instance speaking, not a colleague",
    Effect.gen(function* () {
      const { db, events } = yield* twoChats
      const now = 10 * HOUR
      yield* landed(db, THERON, "aris", now - 2 * HOUR)
      yield* ColleagueStall.sweep(db, events, now)

      const prompt = (yield* noticesIn(db, ARIS))[0]!.prompt as { origin?: unknown }
      expect(prompt.origin).toBeUndefined()
    }),
  )
})
