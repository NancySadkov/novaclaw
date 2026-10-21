
import { describe, expect } from "bun:test"
import { asc, eq } from "drizzle-orm"
import { DateTime, Effect, Layer } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { ProjectV2 } from "@novaclaw/core/project"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionEvent } from "@novaclaw/core/session/event"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionHistory } from "@novaclaw/core/session/history"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionProjector } from "@novaclaw/core/session/projector"
import type { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionMessageTable } from "@novaclaw/core/session/sql"
import { SessionStore } from "@novaclaw/core/session/store"
import { testEffect } from "./lib/effect"

const rootAgent = AgentV2.ID.make("build")
const projects = Layer.succeed(
  ProjectV2.Service,
  ProjectV2.Service.of({ resolve: (directory) => Effect.succeed({ id: ProjectV2.ID.global, directory }) }),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, EventV2.node, SessionProjector.node, SessionStore.node, SessionV2.node]),
    [
      [ProjectV2.node, projects],
      [SessionExecution.node, SessionExecution.noopLayer],
    ],
  ),
)
const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })
const created = DateTime.makeUnsafe(1)

const BODY = "detail ".repeat(400)

const say = (sessionID: SessionSchema.ID, text: string) =>
  Effect.gen(function* () {
    const events = yield* EventV2.Service
    yield* events.publish(SessionEvent.MessageRecorded, {
      sessionID,
      timestamp: created,
      message: SessionMessage.User.make({
        id: SessionMessage.ID.create(),
        type: "user",
        text,
        time: { created },
      }),
    })
  })

const rawSeqs = (sessionID: SessionSchema.ID) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    return (yield* db
      .select({ seq: SessionMessageTable.seq })
      .from(SessionMessageTable)
      .where(eq(SessionMessageTable.session_id, sessionID))
      .orderBy(asc(SessionMessageTable.seq))
      .all()
      .pipe(Effect.orDie)).map((row) => row.seq)
  })

const loaded = (sessionID: SessionSchema.ID) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    return yield* SessionHistory.load(db, sessionID)
  })

const chars = (messages: readonly SessionMessage.Message[]) => JSON.stringify(messages).length

const compactedSource = (title: string) =>
  Effect.gen(function* () {
    const session = yield* SessionV2.Service
    const events = yield* EventV2.Service
    const { db } = yield* Database.Service
    const source = yield* session.create({ location, agent: rootAgent, title })
    for (const index of [1, 2, 3, 4, 5, 6]) yield* say(source.id, `message ${index} ${BODY}`)
    const seqs = yield* rawSeqs(source.id)
    const prefixSeq = seqs[3]!
    yield* events.publish(SessionEvent.Compaction.Ended, {
      sessionID: source.id,
      messageID: SessionMessage.ID.create(),
      timestamp: DateTime.makeUnsafe(2),
      reason: "auto",
      text: "SUMMARY of the first four messages",
      recent: "the tail, verbatim",
      prefixSeq,
      prefixHash: yield* SessionHistory.prefixHash(db, source.id, prefixSeq),
    })
    return { source, seqs, prefixSeq }
  })

describe("forking a chat that has already compacted", () => {
  it.effect("the fork loads the SUMMARY, not the whole raw transcript", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const { source } = yield* compactedSource("compacted source")

      const sourceLoaded = yield* loaded(source.id)
      expect(sourceLoaded.map((message) => message.type)).toEqual(["compaction", "user", "user"])

      const forked = yield* session.fork({ sessionID: source.id })

      expect((yield* rawSeqs(forked.id)).length).toBe((yield* rawSeqs(source.id)).length)

      const forkLoaded = yield* loaded(forked.id)
      expect(forkLoaded.map((message) => message.type)).toEqual(sourceLoaded.map((message) => message.type))
      expect(forkLoaded.length).toBe(3)

      const rawCharacters = chars(
        yield* Effect.gen(function* () {
          const { db } = yield* Database.Service
          const rows = yield* db
            .select()
            .from(SessionMessageTable)
            .where(eq(SessionMessageTable.session_id, forked.id))
            .orderBy(asc(SessionMessageTable.seq))
            .all()
            .pipe(Effect.orDie)
          return rows.map((row) => row.data) as unknown as SessionMessage.Message[]
        }),
      )
      expect(chars(forkLoaded)).toBeLessThan(rawCharacters / 2)

      expect(JSON.stringify(forkLoaded[0])).toContain("SUMMARY of the first four messages")
      expect(JSON.stringify(forkLoaded[0])).toContain("the tail, verbatim")
    }),
  )

  it.effect("a fork of an UNCOMPACTED chat still loads its whole transcript", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const source = yield* session.create({ location, agent: rootAgent, title: "plain source" })
      for (const index of [1, 2, 3]) yield* say(source.id, `plain ${index}`)

      const forked = yield* session.fork({ sessionID: source.id })
      const forkLoaded = yield* loaded(forked.id)
      expect(forkLoaded.map((message) => message.type)).toEqual(["user", "user", "user"])
      expect(forkLoaded.length).toBe((yield* rawSeqs(forked.id)).length)
    }),
  )

  it.effect("forking before the summarised span carries no overlay", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const { db } = yield* Database.Service
      const { source } = yield* compactedSource("boundary source")
      const rows = yield* db
        .select({ id: SessionMessageTable.id, seq: SessionMessageTable.seq })
        .from(SessionMessageTable)
        .where(eq(SessionMessageTable.session_id, source.id))
        .orderBy(asc(SessionMessageTable.seq))
        .all()
        .pipe(Effect.orDie)

      const forked = yield* session.fork({ sessionID: source.id, messageID: rows[2]!.id })
      const forkLoaded = yield* loaded(forked.id)
      expect(forkLoaded.map((message) => message.type)).toEqual(["user", "user"])
      expect(forkLoaded.length).toBe((yield* rawSeqs(forked.id)).length)
    }),
  )
})
