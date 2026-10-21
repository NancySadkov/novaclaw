import { describe, expect } from "bun:test"
import { Effect } from "effect"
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
import { AgentConfigTable } from "@novaclaw/core/agent-config/sql"
import { desc, eq } from "drizzle-orm"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node, SessionProjector.node])))

const NO_HANG = "20 seconds"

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

const handoff = (db: Database.Interface["db"], events: EventV2.Interface, agents: Record<string, string>) =>
  ColleagueHandoff.fromParts({
    db,
    events,
    session: (id) => Effect.succeed({ agent: agents[String(id)] }),
    wake: () => Effect.succeed(true),
    store: {} as never,
    chat: opener(db),
    roster: Effect.succeed(
      [...new Set(["nova", ...Object.values(agents)])].map((id) => ({ id, superior: "nova" })) as never,
    ),
    refresh: Effect.void,
    takenNames: Effect.succeed([]),
    forget: () => Effect.void,
  })

let promoted = 0
const promote = (db: Database.Interface["db"], session: SessionSchema.ID) =>
  Effect.gen(function* () {
    const rows = yield* db
      .select({ prompt: SessionInputTable.prompt })
      .from(SessionInputTable)
      .where(eq(SessionInputTable.session_id, session))
      .orderBy(desc(SessionInputTable.admitted_seq))
      .limit(1)
      .all()
      .pipe(Effect.orDie)
    const row = rows[0]
    if (row === undefined) return
    promoted += 1
    yield* db
      .insert(SessionMessageTable)
      .values([
        {
          id: `msg_c_${promoted}`,
          session_id: session,
          type: "user",
          seq: promoted,
          data: row.prompt,
          time_created: promoted,
        } as never,
      ])
      .run()
      .pipe(Effect.orDie)
  })

const ARIS = "ses_aris" as SessionSchema.ID
const THERON = "ses_theron" as SessionSchema.ID
const KALLIAS = "ses_kallias" as SessionSchema.ID

const ROSTER = { [ARIS]: "aris", [THERON]: "theron", [KALLIAS]: "kallias" }
const SESSION_OF: Record<string, SessionSchema.ID> = { aris: ARIS, theron: THERON, kallias: KALLIAS }

const openAll = (db: Database.Interface["db"]) =>
  Effect.gen(function* () {
    yield* chat(db, { id: ARIS, agent: "aris" })
    yield* chat(db, { id: THERON, agent: "theron" })
    yield* chat(db, { id: KALLIAS, agent: "kallias" })
  })

const admitted = (db: Database.Interface["db"]) =>
  db
    .select({ id: SessionInputTable.id })
    .from(SessionInputTable)
    .all()
    .pipe(
      Effect.map((rows) => rows.length),
      Effect.orDie,
    )

describe("a RING of officers terminates", () => {
  it.effect("A→B→C→A is stored at the closing hop without waking the cycle", () =>
    Effect.gen(function* () {
      ColleagueBound.reset()
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      yield* openAll(db)
      const bridge = handoff(db, events, ROSTER)

      const ring = ["aris", "theron", "kallias"] as const
      let deferred: string | undefined
      for (let turn = 0; turn < 12; turn++) {
        const from = ring[turn % ring.length]!
        const to = ring[(turn + 1) % ring.length]!
        const outcome = yield* bridge.deliver({ from: SESSION_OF[from]!, colleague: to, message: `pass ${turn}` })
        expect(outcome.delivered).toBe(true)
        if (outcome.deferred !== undefined) {
          deferred = outcome.deferred
          break
        }
        yield* promote(db, SESSION_OF[to]!)
      }

      expect(deferred).toContain("loop")
      expect(yield* admitted(db)).toBe(3)
    }).pipe(Effect.timeout(NO_HANG)),
  )
})

describe("simultaneous hand-offs", () => {
  it.effect("the saved recipient interval governs incoming messages from different officers", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      yield* openAll(db)
      yield* db
        .insert(AgentConfigTable)
        .values({
          name: "theron",
          layers: [{ colleagueMessageIntervalMinutes: 15 }] as never,
        })
        .run()
        .pipe(Effect.orDie)
      const bridge = handoff(db, events, ROSTER)

      expect((yield* bridge.deliver({ from: ARIS, colleague: "theron", message: "first" })).delivered).toBe(true)
      const second = yield* bridge.deliver({ from: KALLIAS, colleague: "theron", message: "second" })
      expect(second.delivered).toBe(false)
      expect(second.refused).toBe("Rate-limit 1 message per 15 minutes - respect everyone's time.")
      expect(yield* admitted(db)).toBe(1)
    }).pipe(Effect.timeout(NO_HANG)),
  )

  it.effect("a direct superior can send repeatedly without spending a subordinate's interval", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      yield* openAll(db)
      const nova = "ses_nova" as SessionSchema.ID
      yield* chat(db, { id: nova, agent: "nova" })
      const bridge = handoff(db, events, { ...ROSTER, [nova]: "nova" })

      expect((yield* bridge.deliver({ from: nova, colleague: "theron", message: "first" })).delivered).toBe(true)
      expect((yield* bridge.deliver({ from: nova, colleague: "theron", message: "second" })).delivered).toBe(true)
      expect((yield* bridge.deliver({ from: ARIS, colleague: "theron", message: "peer" })).delivered).toBe(true)
      expect(yield* admitted(db)).toBe(3)
    }).pipe(Effect.timeout(NO_HANG)),
  )

  it.effect("concurrent sends admit only one message within the officer interval", () =>
    Effect.gen(function* () {
      ColleagueBound.reset()
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      yield* openAll(db)
      const bridge = handoff(db, events, ROSTER)

      const attempts = ColleagueBound.RATE_LIMIT + 6
      const results = yield* Effect.all(
        Array.from({ length: attempts }, (_, n) =>
          bridge.deliver({ from: ARIS, colleague: "theron", message: `burst ${n}` }),
        ),
        { concurrency: "unbounded" },
      )

      const delivered = results.filter((r) => r.delivered).length
      expect(delivered).toBe(1)
      for (const result of results.filter((r) => !r.delivered))
        expect(result.refused).toBe("Rate-limit 1 message per 60 minutes - respect everyone's time.")
      expect(yield* admitted(db)).toBe(delivered)
    }).pipe(Effect.timeout(NO_HANG)),
  )

  it.effect("two colleagues writing to each OTHER at once both complete", () =>
    Effect.gen(function* () {
      ColleagueBound.reset()
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      yield* openAll(db)
      const bridge = handoff(db, events, ROSTER)

      const [a, b] = yield* Effect.all(
        [
          bridge.deliver({ from: ARIS, colleague: "theron", message: "from aris" }),
          bridge.deliver({ from: THERON, colleague: "aris", message: "from theron" }),
        ],
        { concurrency: "unbounded" },
      )

      expect(a.delivered).toBe(true)
      expect(b.delivered).toBe(true)
      expect(yield* admitted(db)).toBe(2)
    }).pipe(Effect.timeout(NO_HANG)),
  )

  it.effect("a colleague messaging ITSELF is refused, not admitted into its own chat", () =>
    Effect.gen(function* () {
      ColleagueBound.reset()
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      yield* openAll(db)
      const bridge = handoff(db, events, ROSTER)

      const outcome = yield* bridge.deliver({ from: ARIS, colleague: "aris", message: "note to self" })
      expect(outcome.delivered).toBe(false)
      expect(outcome.refused).toContain("own chat")
      expect(yield* admitted(db)).toBe(0)
    }).pipe(Effect.timeout(NO_HANG)),
  )
})
