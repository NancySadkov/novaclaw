import fs from "node:fs"
import path from "node:path"
import { beforeEach, describe, expect, test } from "bun:test"
import { Clock, Effect } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { ColleagueBound } from "@novaclaw/core/session/colleague-bound"
import { ColleagueHandoff } from "@novaclaw/core/session/colleague-handoff"
import { RosterChat } from "@novaclaw/core/session/roster-chat"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionInputTable, SessionMessageTable, SessionTable } from "@novaclaw/core/session/sql"
import { Database } from "@novaclaw/core/database/database"
import { eq } from "drizzle-orm"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node, SessionProjector.node])))

const chat = (db: Database.Interface["db"], input: { id: SessionSchema.ID; agent: string }) =>
  db
    .insert(SessionTable)
    .values([
      {
        id: input.id,
        slug: input.id,
        directory: process.cwd(),
        title: `${input.agent}'s chat`,
        version: "test",
        agent: input.agent,
        time_created: 1,
        time_updated: 1,
      },
    ])
    .run()
    .pipe(Effect.orDie)

const opener = (db: Database.Interface["db"]) => (colleague: string) =>
  RosterChat.chatFor(db, colleague).pipe(
    Effect.map((row) => (row === undefined ? undefined : SessionSchema.ID.make(row.id))),
  )

const handoff = (
  db: Database.Interface["db"],
  events: EventV2.Interface,
  agents: Record<string, string>,
  woke?: string[],
) =>
  ColleagueHandoff.fromParts({
    db,
    events,
    session: (id) => Effect.succeed({ agent: agents[String(id)] }),
    wake: (id) => {
      woke?.push(String(id))
      return Effect.succeed(true)
    },
    store: {} as never,
    chat: opener(db),
    roster: Effect.succeed([...new Set(["nova", ...Object.values(agents)])].map((id) => ({ id, superior: "nova" })) as never),
    refresh: Effect.void,
    takenNames: Effect.succeed([]),
    forget: () => Effect.void,
  })

const ARIS = "ses_aris" as SessionSchema.ID
const THERON = "ses_theron" as SessionSchema.ID
const KALLIAS = "ses_kallias" as SessionSchema.ID
const NOVA = "ses_nova" as SessionSchema.ID
const ROSTER = { [ARIS]: "aris", [THERON]: "theron", [KALLIAS]: "kallias", [NOVA]: "nova" }

const admitted = (db: Database.Interface["db"], session: SessionSchema.ID) =>
  db
    .select({ prompt: SessionInputTable.prompt })
    .from(SessionInputTable)
    .where(eq(SessionInputTable.session_id, session))
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) =>
        rows.map((row) => {
          const prompt = row.prompt as { origin?: Record<string, unknown>; text?: string }
          return { origin: prompt.origin ?? {}, text: prompt.text ?? "" }
        }),
      ),
    )

const threeChats = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* chat(db, { id: ARIS, agent: "aris" })
  yield* chat(db, { id: THERON, agent: "theron" })
  yield* chat(db, { id: KALLIAS, agent: "kallias" })
  yield* chat(db, { id: NOVA, agent: "nova" })
  return { db, events: yield* EventV2.Service }
})

beforeEach(() => ColleagueBound.reset())

describe("addressing several colleagues at once", () => {
  it.effect(
    "one message reaches every colleague, each in their OWN chat",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats

      const outcome = yield* handoff(db, events, ROSTER).deliverGroup({
        from: ARIS,
        colleagues: ["theron", "kallias"],
        message: "ship review at four?",
      })

      expect(outcome.delivered).toEqual(["theron", "kallias"])
      expect(outcome.conversation).toMatch(/^cnv_/)
      expect((yield* admitted(db, THERON)).length).toBe(1)
      expect((yield* admitted(db, KALLIAS)).length).toBe(1)
      expect((yield* admitted(db, ARIS)).length).toBe(0)
    }),
  )

  it.effect(
    "every copy agrees: same conversation, same participants, sender included",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats

      yield* handoff(db, events, ROSTER).deliverGroup({
        from: ARIS,
        colleagues: ["theron", "kallias"],
        message: "ship review at four?",
      })

      const theron = (yield* admitted(db, THERON))[0]!.origin
      const kallias = (yield* admitted(db, KALLIAS))[0]!.origin
      expect(theron["conversation"]).toBe(kallias["conversation"])
      expect(theron["participants"]).toEqual(["aris", "theron", "kallias"])
      expect(kallias["participants"]).toEqual(["aris", "theron", "kallias"])
      expect(theron["relation"]).toBe("peer")
    }),
  )

  it.effect(
    "the participants list names exactly who RECEIVED it",
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      yield* chat(db, { id: ARIS, agent: "aris" })
      yield* chat(db, { id: THERON, agent: "theron" })

      const outcome = yield* handoff(db, events, ROSTER).deliverGroup({
        from: ARIS,
        colleagues: ["theron", "kallias"],
        message: "ship review at four?",
      })

      expect(outcome.delivered).toEqual(["theron"])
      expect(outcome.missing).toEqual(["kallias"])
      expect((yield* admitted(db, THERON))[0]!.origin["participants"]).toEqual(["aris", "theron"])
    }),
  )

  it.effect(
    "the loop bound is charged ONCE PER RECIPIENT",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats

      yield* handoff(db, events, ROSTER).deliverGroup({
        from: ARIS,
        colleagues: ["theron", "kallias"],
        message: "ship review at four?",
      })

      expect(ColleagueBound.recent(String(ARIS), yield* Clock.currentTimeMillis)).toBe(2)
    }),
  )

  it.effect(
    "a group over the activity budget is stored whole but wakes nobody",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats

      ColleagueBound.recordMany(String(ARIS), yield* Clock.currentTimeMillis, ColleagueBound.RATE_LIMIT - 1)

      const outcome = yield* handoff(db, events, ROSTER).deliverGroup({
        from: ARIS,
        colleagues: ["theron", "kallias"],
        message: "ship review at four?",
      })

      expect(outcome.delivered).toEqual(["theron", "kallias"])
      expect(outcome.started).toBe(false)
      expect(outcome.deferred).toContain("budget")
      expect((yield* admitted(db, THERON)).length).toBe(1)
      expect((yield* admitted(db, KALLIAS)).length).toBe(1)
    }),
  )

  it.effect(
    "no conference SESSION is created — one chat per agent still holds",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats

      yield* handoff(db, events, ROSTER).deliverGroup({
        from: ARIS,
        colleagues: ["theron", "kallias"],
        message: "ship review at four?",
      })

      const sessions = yield* db.select({ id: SessionTable.id }).from(SessionTable).all().pipe(Effect.orDie)
      expect(sessions.map((row) => row.id).sort()).toEqual([ARIS, KALLIAS, THERON, NOVA].sort())
    }),
  )

  it.effect(
    "naming only yourself is refused, and nothing is charged",
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      yield* chat(db, { id: ARIS, agent: "aris" })

      const outcome = yield* handoff(db, events, ROSTER).deliverGroup({
        from: ARIS,
        colleagues: ["aris"],
        message: "talking to myself",
      })

      expect(outcome.refused).toBeDefined()
      expect(outcome.delivered).toEqual([])
      expect(ColleagueBound.recent(String(ARIS), yield* Clock.currentTimeMillis)).toBe(0)
    }),
  )

  it.effect(
    "the note tells the receiver how to answer the ROOM, not just the sender",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats

      yield* handoff(db, events, ROSTER).deliverGroup({
        from: ARIS,
        colleagues: ["theron", "kallias"],
        message: "ship review at four?",
      })

      const note = (yield* admitted(db, THERON))[0]!.text
      expect(note).toContain('op "ask_group"')
      expect(note).toContain("aris")
      expect(note).toContain("kallias")
      expect(note).not.toMatch(/colleagues \[[^\]]*"theron"/)
    }),
  )

  it.effect(
    "a 1:1 hand-off's note is untouched",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats

      yield* handoff(db, events, ROSTER).deliver({
        from: ARIS,
        colleague: "theron",
        message: "the ledger, please",
      })

      const note = (yield* admitted(db, THERON))[0]!.text
      expect(note).toContain('op "ask"')
      expect(note).not.toContain("ask_group")
    }),
  )
})

const peerMessageFrom = (
  db: Database.Interface["db"],
  session: SessionSchema.ID,
  from: string,
  path?: ReadonlyArray<string>,
  participants?: ReadonlyArray<string>,
) =>
  db
    .insert(SessionMessageTable)
    .values([
      {
        id: `msg_peer_${from}_${session}`,
        session_id: session,
        type: "user",
        seq: 1,
        data: {
          text: "earlier question",
          origin: {
            via: "agent",
            relation: "peer",
            label: from,
            hops: 1,
            ...(path ? { path: [...path] } : {}),
            ...(participants ? { participants: [...participants] } : {}),
          },
        },
        time_created: 1,
      } as never,
    ])
    .run()
    .pipe(Effect.orDie)

describe("a reply INFORMS the room, it does not summon it", () => {
  it.effect(
    "🔴 only the colleague being ANSWERED is woken; the rest are durable but dormant",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      yield* peerMessageFrom(db, THERON, "aris")

      const woke: string[] = []
      const outcome = yield* handoff(db, events, ROSTER, woke).deliverGroup({
        from: THERON,
        colleagues: ["aris", "kallias"],
        message: "the quarter closed cleanly",
      })

      expect(outcome.delivered).toEqual(["aris", "kallias"])
      expect(woke).toEqual([String(ARIS)])
      expect((yield* admitted(db, KALLIAS)).length).toBe(1)
    }),
  )

  it.effect(
    "the bystander's note says nobody is waiting — and how to speak up",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      yield* peerMessageFrom(db, THERON, "aris")
      yield* handoff(db, events, ROSTER).deliverGroup({
        from: THERON,
        colleagues: ["aris", "kallias"],
        message: "the quarter closed cleanly",
      })

      const note = (yield* admitted(db, KALLIAS))[0]!.text
      expect(note).toMatch(/kept informed/i)
      expect(note).not.toMatch(/Answer once/i)
      expect(note).toContain("ask_group")
    }),
  )

  it.effect(
    "🔴 the bystander's copy is MARKED an announce, so it is not read as an unanswered ask",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      yield* peerMessageFrom(db, THERON, "aris")
      yield* handoff(db, events, ROSTER).deliverGroup({
        from: THERON,
        colleagues: ["aris", "kallias"],
        message: "the quarter closed cleanly",
      })

      expect((yield* admitted(db, KALLIAS))[0]!.origin["announce"]).toBe(true)

      expect((yield* admitted(db, ARIS)).at(-1)!.origin["announce"]).toBeUndefined()
    }),
  )

  it.effect(
    "🔴 `participants` names EXACTLY who received it, and rate is charged for exactly those",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      const result = yield* handoff(db, events, ROSTER).deliverGroup({
        from: NOVA,
        colleagues: ["aris", "kallias", "ghost"],
        message: "the quarter closed cleanly",
      })

      expect(result.delivered.toSorted()).toEqual(["aris", "kallias"])
      expect(result.missing).toContain("ghost")

      for (const session of [ARIS, KALLIAS]) {
        const origin = (yield* admitted(db, session))[0]!.origin as { participants?: string[] }
        expect(origin.participants?.toSorted()).toEqual(["aris", "kallias", "nova"])
      }

      expect(ColleagueBound.recent(String(NOVA), yield* Clock.currentTimeMillis)).toBe(2)
    }),
  )

  test("🔴 the landing loop resolves NO chat of its own — the race is removed, not handled", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "..", "src", "session", "colleague-handoff.ts"), "utf8")
    const group = source.slice(source.indexOf("deliverGroup: Effect.fn"))
    const landing = group.slice(group.indexOf("for (const entry of turns)"))
    expect(landing).toContain("chats.get(entry.colleague)")
    expect(landing).not.toContain("chatFor")
  })

  it.effect(
    "🔴 a BYSTANDER taking up the invitation reaches the originator, who is on its path",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      yield* peerMessageFrom(db, KALLIAS, "theron", ["aris", "theron"], ["aris", "theron", "kallias"])

      const result = yield* handoff(db, events, ROSTER).deliverGroup({
        from: KALLIAS,
        colleagues: ["aris", "theron"],
        message: "one more thing about the ledger",
      })

      expect(result.delivered.toSorted()).toEqual(["aris", "theron"])
      expect(result.refused).toBeUndefined()
      expect((yield* admitted(db, ARIS)).length).toBe(1)
    }),
  )

  it.effect(
    "a fresh QUESTION still wakes everyone — the damper is on replies only",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      const woke: string[] = []
      yield* handoff(db, events, ROSTER, woke).deliverGroup({
        from: ARIS,
        colleagues: ["theron", "kallias"],
        message: "did the quarter close cleanly?",
      })
      expect(woke.sort()).toEqual([String(KALLIAS), String(THERON)].sort())
    }),
  )
})

describe("a cycle is decided per recipient, not against the whole room", () => {
  it.effect(
    "a participant already in the chain receives the message without waking the room",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      yield* peerMessageFrom(db, KALLIAS, "theron", ["aris", "theron"])

      const outcome = yield* handoff(db, events, ROSTER).deliverGroup({
        from: KALLIAS,
        colleagues: ["aris", "nova"],
        message: "who owns the ledger?",
      })

      expect(outcome.delivered).toEqual(["aris", "nova"])
      expect(outcome.missing).toEqual([])
      expect(outcome.refused).toBeUndefined()
      expect(outcome.deferred).toContain("loop")
      expect(outcome.started).toBe(false)
      expect((yield* admitted(db, NOVA)).length).toBe(1)
      const toAris = yield* admitted(db, ARIS)
      expect(toAris.length).toBe(1)
      expect(toAris[0]!.text).toContain("who owns the ledger?")
    }),
  )

  it.effect(
    "the participants list names every stored recipient, even when waking is deferred",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      yield* peerMessageFrom(db, KALLIAS, "theron", ["aris", "theron"])
      yield* handoff(db, events, ROSTER).deliverGroup({
        from: KALLIAS,
        colleagues: ["aris", "nova"],
        message: "who owns the ledger?",
      })
      expect((yield* admitted(db, NOVA))[0]!.origin["participants"]).toEqual(["kallias", "aris", "nova"])
    }),
  )

  it.effect(
    "the chain is CARRIED, so the next hop can decide",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      yield* peerMessageFrom(db, KALLIAS, "theron", ["aris", "theron"])
      yield* handoff(db, events, ROSTER).deliverGroup({
        from: KALLIAS,
        colleagues: ["nova"],
        message: "who owns the ledger?",
      })
      expect((yield* admitted(db, NOVA))[0]!.origin["path"]).toEqual(["aris", "theron", "kallias"])
    }),
  )
})

describe("the originator is told its chain came back around", () => {
  it.effect(
    "the agent that started the chain receives the actual message",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      yield* peerMessageFrom(db, KALLIAS, "theron", ["aris", "theron"])

      const outcome = yield* handoff(db, events, ROSTER).deliver({
        from: KALLIAS,
        colleague: "aris",
        message: "who owns the ledger?",
      })

      expect(outcome.delivered).toBe(true)
      expect(outcome.deferred).toContain("loop")
      const notice = yield* admitted(db, ARIS)
      expect(notice.length).toBe(1)
      expect(notice[0]!.text).toContain("who owns the ledger?")
    }),
  )

  it.effect(
    "the deferred message retains its peer origin and path",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      yield* peerMessageFrom(db, KALLIAS, "theron", ["aris", "theron"])
      yield* handoff(db, events, ROSTER).deliver({ from: KALLIAS, colleague: "aris", message: "?" })

      const origin = (yield* admitted(db, ARIS))[0]!.origin
      expect(origin["relation"]).toBe("peer")
      expect(origin["path"]).toEqual(["aris", "theron", "kallias"])
    }),
  )

  it.effect(
    "the sender's own loop tells nobody else — there is no third party to inform",
    Effect.gen(function* () {
      const { db, events } = yield* threeChats
      yield* peerMessageFrom(db, THERON, "aris", ["aris"])
      const outcome = yield* handoff(db, events, ROSTER).deliver({
        from: THERON,
        colleague: "aris",
        message: "it balances",
      })
      expect(outcome.delivered).toBe(true)
    }),
  )
})
