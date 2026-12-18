import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { ColleagueHandoff } from "@novaclaw/core/session/colleague-handoff"
import { RosterChat } from "@novaclaw/core/session/roster-chat"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionOrigin } from "@novaclaw/core/session/origin"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionInputTable, SessionTable } from "@novaclaw/core/session/sql"
import { Database } from "@novaclaw/core/database/database"
import { eq } from "drizzle-orm"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node, SessionProjector.node])))

const ELARA = "ses_elara" as SessionSchema.ID
const KALLIAS = "ses_kallias" as SessionSchema.ID
const ELARA_WORKER = "ses_elara_worker" as SessionSchema.ID

const chats = Effect.gen(function* () {
  const { db } = yield* Database.Service
  for (const [id, agent] of [[ELARA, "elara"], [KALLIAS, "kallias"]] as const)
    yield* db
      .insert(SessionTable)
      .values([{ id, slug: id, directory: process.cwd(), title: agent, version: "test", agent, time_created: 1, time_updated: 1 }])
      .run()
      .pipe(Effect.orDie)
  return { db, events: yield* EventV2.Service }
})

const handoff = (db: Database.Interface["db"], events: EventV2.Interface, operator: string, woke: string[]) =>
  ColleagueHandoff.fromParts({
    db,
    events,
    session: (id) =>
      Effect.succeed(
        id === ELARA_WORKER
          ? { agent: "elara", parentID: ELARA }
          : { agent: { [ELARA]: "elara", [KALLIAS]: "kallias" }[String(id)] },
      ),
    wake: (id) => Effect.sync(() => (woke.push(String(id)), true)),
    store: { operatorAgent: () => Effect.succeed(operator) } as never,
    chat: (colleague) =>
      RosterChat.chatFor(db, colleague).pipe(Effect.map((row) => (row ? SessionSchema.ID.make(row.id) : undefined))),
    roster: Effect.succeed([
      { id: "owner", kind: "human", superior: "owner" },
      { id: "nova", superior: "owner" },
      { id: "elara", name: "Elara", superior: "owner" },
      { id: "kallias", name: "Kallias", superior: "nova" },
    ] as never),
    refresh: Effect.void,
    takenNames: Effect.succeed([]),
    forget: () => Effect.void,
  })

const admitted = (db: Database.Interface["db"], session: SessionSchema.ID) =>
  db
    .select({ prompt: SessionInputTable.prompt })
    .from(SessionInputTable)
    .where(eq(SessionInputTable.session_id, session))
    .all()
    .pipe(Effect.orDie, Effect.map((rows) => rows.map((row) => row.prompt as { text: string; origin?: any })))

describe("the instance operator prompts a colleague directly", () => {
  it.effect(
    "the operator's words land in a colleague's chat outside the chain of command, signed as the operator",
    Effect.gen(function* () {
      const { db, events } = yield* chats
      const woke: string[] = []
      const outcome = yield* handoff(db, events, "elara", woke).promptAsOperator({
        from: ELARA,
        colleague: "Kallias",
        message: "the gas is still on in the kitchen; check the stove sensor",
      })
      expect(outcome).toEqual({ recipient: "kallias", chatID: KALLIAS, started: true })
      expect(woke).toEqual([KALLIAS])
      const [prompt] = yield* admitted(db, KALLIAS)
      expect(prompt!.text).toBe("the gas is still on in the kitchen; check the stove sensor")
      expect(prompt!.origin).toEqual({ via: "operator", sessionID: ELARA, agent: "elara", name: "Elara" })
      expect(SessionOrigin.modelHeader(prompt!.origin)).toBe("[from your operator, Elara]\n")
    }),
  )

  it.effect(
    "anyone who is not the operator, or the operator's own worker, is refused and writes nothing",
    Effect.gen(function* () {
      const { db, events } = yield* chats
      const woke: string[] = []
      const notOperator = yield* handoff(db, events, "owner", woke).promptAsOperator({
        from: ELARA,
        colleague: "kallias",
        message: "hello",
      })
      expect("refused" in notOperator).toBe(true)
      const fromWorker = yield* handoff(db, events, "elara", woke).promptAsOperator({
        from: ELARA_WORKER,
        colleague: "kallias",
        message: "hello",
      })
      expect("refused" in fromWorker).toBe(true)
      const unknown = yield* handoff(db, events, "elara", woke).promptAsOperator({
        from: ELARA,
        colleague: "nobody",
        message: "hello",
      })
      expect("refused" in unknown).toBe(true)
      expect(yield* admitted(db, KALLIAS)).toEqual([])
      expect(woke).toEqual([])
    }),
  )
})
