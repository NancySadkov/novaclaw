import fs from "fs/promises"
import path from "path"
import { describe, expect } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Database } from "@novaclaw/core/database/database"
import { FileObservation } from "@novaclaw/core/file-observation"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionCompactionTable, SessionMessageTable, SessionTable } from "@novaclaw/core/session/sql"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, FileObservation.node])))

let sessions = 0
const chat = () =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const sessionID = SessionV2.ID.make(`ses_file_observation_${++sessions}_${Date.now()}`)
    yield* db
      .insert(SessionTable)
      .values({ id: sessionID, slug: sessionID, directory: process.cwd(), title: "t", version: "t" })
      .run()
      .pipe(Effect.orDie)
    let seq = 0
    const say = () =>
      Effect.gen(function* () {
        const id = SessionMessage.ID.create()
        yield* db
          .insert(SessionMessageTable)
          .values({ id, session_id: sessionID, type: "assistant", seq: ++seq, data: {} as never })
          .run()
          .pipe(Effect.orDie)
        return id
      })
    const compact = () =>
      db
        .insert(SessionCompactionTable)
        .values({
          id: SessionMessage.ID.create(),
          session_id: sessionID,
          seq: ++seq,
          prefix_seq: seq - 1,
          prefix_hash: "h",
          reason: "auto",
          summary: "s",
          recent: "r",
          time_created: Date.now(),
        })
        .run()
        .pipe(Effect.orDie)
    const clear = () => db.delete(SessionMessageTable).where(eq(SessionMessageTable.session_id, sessionID)).run().pipe(Effect.orDie)
    return { sessionID, say, compact, clear }
  })

const withFile = <A, E, R>(text: string, body: (target: FileObservation.Target) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.promise(() => tmpdir()),
    (tmp) => {
      const target = { canonical: path.join(tmp.path, "file.txt"), resource: "file.txt" }
      return Effect.promise(() => fs.writeFile(target.canonical, text)).pipe(Effect.andThen(body(target)))
    },
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  )

const readAll = (service: FileObservation.Interface, seen: FileObservation.Seen) =>
  Effect.gen(function* () {
    const version = yield* service.snapshot(seen.target)
    return yield* service.record({
      ...seen,
      version,
      coverage: { start: 0, end: version.totalLength, total: version.totalLength, full: true },
    })
  })

const refusal = (service: FileObservation.Interface, sessionID: SessionV2.ID, target: FileObservation.Target) =>
  service.validate({ sessionID, target }).pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  )

describe("FileObservation", () => {
  it.live("a file read in full stays known in later turns of the same chat", () =>
    withFile("seen bytes", (target) =>
      Effect.gen(function* () {
        const service = yield* FileObservation.Service
        const { sessionID, say } = yield* chat()
        expect(yield* refusal(service, sessionID, target)).toBe("missing")
        expect(yield* readAll(service, { sessionID, messageID: yield* say(), target })).toEqual({ coverage: "full" })
        yield* say()
        yield* say()
        expect(yield* service.validate({ sessionID, target })).toBe((yield* service.snapshot(target)).digest)
        const other = yield* chat()
        expect(yield* refusal(service, other.sessionID, target)).toBe("missing")
      }),
    ),
  )

  it.live("what the chat wrote itself is known, with nothing to read back", () =>
    withFile("draft", (target) =>
      Effect.gen(function* () {
        const service = yield* FileObservation.Service
        const { sessionID, say } = yield* chat()
        yield* Effect.promise(() => fs.writeFile(target.canonical, "the chat's own words"))
        yield* service.wrote({ sessionID, messageID: yield* say(), target })
        expect(yield* service.validate({ sessionID, target })).toBe((yield* service.snapshot(target)).digest)
      }),
    ),
  )

  it.live("compaction forgets what the summarized messages saw", () =>
    withFile("seen bytes", (target) =>
      Effect.gen(function* () {
        const service = yield* FileObservation.Service
        const { sessionID, say, compact } = yield* chat()
        yield* readAll(service, { sessionID, messageID: yield* say(), target })
        yield* compact()
        expect(yield* refusal(service, sessionID, target)).toBe("missing")
        yield* readAll(service, { sessionID, messageID: yield* say(), target })
        expect(yield* service.validate({ sessionID, target })).toBeString()
      }),
    ),
  )

  it.live("clearing the chat forgets every file it saw", () =>
    withFile("seen bytes", (target) =>
      Effect.gen(function* () {
        const service = yield* FileObservation.Service
        const { sessionID, say, clear } = yield* chat()
        yield* readAll(service, { sessionID, messageID: yield* say(), target })
        yield* clear()
        expect(yield* refusal(service, sessionID, target)).toBe("missing")
      }),
    ),
  )

  it.live("pages add up to a complete read only for one version of the file", () =>
    withFile("one\ntwo\nthree", (target) =>
      Effect.gen(function* () {
        const service = yield* FileObservation.Service
        const { sessionID, say } = yield* chat()
        const seen = { sessionID, messageID: yield* say(), target }
        const version = yield* service.snapshot(target)
        expect(yield* service.record({ ...seen, version, coverage: { start: 0, end: 1, total: 3, full: false } })).toEqual({
          coverage: "partial",
        })
        expect(yield* refusal(service, sessionID, target)).toBe("partial")
        expect(yield* service.record({ ...seen, version, coverage: { start: 1, end: 3, total: 3, full: false } })).toEqual({
          coverage: "full",
        })
        yield* Effect.promise(() => fs.writeFile(target.canonical, "one\nchanged\nthree"))
        const changed = yield* service.snapshot(target)
        expect(yield* service.record({ ...seen, version: changed, coverage: { start: 1, end: 3, total: 3, full: false } })).toEqual({
          coverage: "partial",
        })
      }),
    ),
  )
})
