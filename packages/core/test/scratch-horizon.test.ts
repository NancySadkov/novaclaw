import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { eq } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { DAY_MS } from "@novaclaw/schema/scratch-horizon"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import type { Database } from "@novaclaw/core/database/database"
import { DatabaseMigration } from "@novaclaw/core/database/migration"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionComponentTable, SessionTable } from "@novaclaw/core/session/sql"
import { ScratchHorizon } from "@novaclaw/core/scratch/horizon"
import { ScratchHorizonTable } from "@novaclaw/core/scratch/horizon.sql"
import { ScratchTrash } from "@novaclaw/core/scratch/trash"
import { tmpdir } from "./fixture/tmpdir"

const born = Date.now() + DAY_MS
const sessionID = SessionSchema.ID.make("ses_iris")
const config = (value: Record<string, unknown> = {}) => Schema.decodeUnknownSync(ConfigAgent.Info)(value)
type Db = Database.Interface["db"]

const file = async (folder: string, name: string, modified: number) => {
  const target = path.join(folder, name)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, name)
  await fs.utimes(target, modified / 1_000, modified / 1_000)
  return target
}

const fixture = async <A>(run: (db: Db, folder: string) => Effect.Effect<A, unknown>) => {
  await using temporary = await tmpdir()
  const prior = process.env.NOVACLAW_SCRATCH_ROOT
  process.env.NOVACLAW_SCRATCH_ROOT = temporary.path
  const folder = path.join(temporary.path, "iris")
  await fs.mkdir(folder)
  try {
    return await Effect.runPromise(
      Effect.gen(function* () {
        const db = yield* EffectDrizzleSqlite.makeWithDefaults()
        yield* db.run("PRAGMA foreign_keys = ON")
        yield* DatabaseMigration.apply(db)
        yield* db
          .insert(SessionTable)
          .values({
            id: sessionID,
            agent: "iris",
            slug: "iris",
            title: "Iris",
            directory: folder,
            version: "test",
            time_created: born,
            time_updated: born,
          })
          .run()
        return yield* run(db, folder)
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
    )
  } finally {
    if (prior === undefined) delete process.env.NOVACLAW_SCRATCH_ROOT
    else process.env.NOVACLAW_SCRATCH_ROOT = prior
  }
}

describe("officer scratch horizon", () => {
  test("an officer that opted out of cleanup is never listed or warned; the default cleans and creates ./saved", async () => {
    await fixture((db, folder) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => file(folder, "old.txt", born - 1))
        const optedOut = yield* ScratchHorizon.sweep(db, { iris: [config({ scratchCleanup: false })] }, born + 3 * DAY_MS)
        expect(optedOut).toBe(0)
        expect(yield* Effect.promise(() => Bun.file(path.join(folder, ScratchTrash.LIST_NAME)).exists())).toBe(false)
        expect(yield* ScratchHorizon.pendingNotice(db, "iris", sessionID)).toBeUndefined()

        expect(yield* ScratchHorizon.sweep(db, { iris: [config()] }, born + 3 * DAY_MS)).toBe(1)
        expect(yield* Effect.promise(() => fs.stat(path.join(folder, "saved")).then((info) => info.isDirectory()))).toBe(true)
        const pending = yield* ScratchHorizon.pendingNotice(db, "iris", sessionID)
        expect(pending, "a written list raised no cleanup warning").toBeDefined()
        expect(yield* ScratchHorizon.pendingNotice(db, "iris", SessionSchema.ID.make("ses_other"))).toBeUndefined()
      }),
    )
  })

  test("an empty list raises no warning", async () => {
    await fixture((db) =>
      Effect.gen(function* () {
        expect(yield* ScratchHorizon.sweep(db, { iris: [config()] }, born + 3 * DAY_MS)).toBe(1)
        expect(yield* ScratchHorizon.pendingNotice(db, "iris", sessionID)).toBeUndefined()
      }),
    )
  })

  test("three-day cycles list first, recheck used files, and only delete the preceding list", async () => {
    await fixture((db, folder) =>
      Effect.gen(function* () {
        const stale = yield* Effect.promise(() => file(folder, "tmp/old-context.txt", born - 1))
        const kept = yield* Effect.promise(() => file(folder, "important notes.txt", born - 1))
        const later = yield* Effect.promise(() => file(folder, "new.txt", born + DAY_MS))
        const trash = (yield* Effect.promise(() => ScratchTrash.open(folder)))!
        yield* Effect.promise(() => trash.write([stale]))
        const tick = (day: number) => ScratchHorizon.sweep(db, { iris: [config()] }, born + day * DAY_MS)
        expect(yield* tick(2)).toBe(0)
        expect(yield* tick(3)).toBe(1)
        expect(yield* Effect.promise(() => Bun.file(stale).exists())).toBe(true)
        expect(yield* Effect.promise(() => trash.read())).toEqual([kept, stale].sort())
        yield* Effect.promise(() => fs.utimes(kept, (born + 4 * DAY_MS) / 1_000, (born + 4 * DAY_MS) / 1_000))
        expect(yield* tick(5)).toBe(0)
        expect(yield* tick(6)).toBe(1)
        expect(yield* Effect.promise(() => Bun.file(stale).exists())).toBe(false)
        expect(yield* Effect.promise(() => fs.stat(path.dirname(stale)).then(() => true, () => false))).toBe(false)
        expect(yield* Effect.promise(() => Bun.file(kept).exists())).toBe(true)
        expect(yield* Effect.promise(() => Bun.file(later).exists())).toBe(true)
        expect(yield* Effect.promise(() => trash.read())).toEqual([later])
      }),
    )
  })

  test("removing trash-list preserves its files and produces a fresh review list", async () => {
    await fixture((db, folder) =>
      Effect.gen(function* () {
        const stale = yield* Effect.promise(() => file(folder, "keep.txt", born - 1))
        const tick = (day: number) =>
          ScratchHorizon.sweep(db, { iris: [config()] }, born + day * DAY_MS)
        yield* tick(3)
        yield* Effect.promise(() => fs.unlink(path.join(folder, ScratchTrash.LIST_NAME)))
        yield* tick(6)
        expect(yield* Effect.promise(() => Bun.file(stale).exists())).toBe(true)
        expect(yield* Effect.promise(() => fs.readFile(path.join(folder, ScratchTrash.LIST_NAME), "utf8"))).toBe(
          stale + "\n",
        )
      }),
    )
  })

  test("an interrupted scan never consumes a replacement list, even after a long outage", async () => {
    await fixture((db, folder) =>
      Effect.gen(function* () {
        const stale = yield* Effect.promise(() => file(folder, "work.txt", born - 1))
        yield* db
          .insert(ScratchHorizonTable)
          .values({
            agent: "iris",
            session_id: sessionID,
            cycle_at: born + 3 * DAY_MS,
            horizon_days: 3,
            phase: "scan",
          })
          .run()
        const trash = (yield* Effect.promise(() => ScratchTrash.open(folder)))!
        yield* Effect.promise(() => trash.write([stale]))
        expect(yield* ScratchHorizon.sweep(db, { iris: [config()] }, born + 20 * DAY_MS)).toBe(1)
        expect(yield* Effect.promise(() => Bun.file(stale).exists())).toBe(true)
        const [state] = yield* db.select().from(ScratchHorizonTable).all()
        expect(state).toMatchObject({ phase: "idle", completed_at: born + 20 * DAY_MS })
      }),
    )
  })

  test("changing the horizon starts a fresh list and grace period", async () => {
    await fixture((db, folder) =>
      Effect.gen(function* () {
        const stale = yield* Effect.promise(() => file(folder, "keep.txt", born - 1))
        const sweep = (days: readonly number[], day: number) =>
          ScratchHorizon.sweep(db, { iris: days.map((horizonDays) => config({ horizonDays })) }, born + day * DAY_MS)
        expect(yield* sweep([7], 3)).toBe(0)
        expect(yield* sweep([7, 2], 3)).toBe(1)
        expect(yield* sweep([2], 4)).toBe(0)
        expect(yield* sweep([1], 4)).toBe(1)
        expect(yield* Effect.promise(() => Bun.file(stale).exists())).toBe(true)
        expect(yield* sweep([1], 5)).toBe(1)
        expect(yield* Effect.promise(() => Bun.file(stale).exists())).toBe(false)
      }),
    )
  })

  test("chat, human, disabled, worker and archived sessions are never cleaned", async () => {
    await fixture((db, folder) =>
      Effect.gen(function* () {
        const stale = yield* Effect.promise(() => file(folder, "work.txt", born - 1))
        for (const value of [
          { kind: "chat" },
          { kind: "human" },
          { disabled: true },
          { mode: "subagent" },
        ])
          expect(yield* ScratchHorizon.sweep(db, { iris: [config(value)] }, born + 4 * DAY_MS)).toBe(0)
        yield* db
          .update(SessionTable)
          .set({ parent_id: SessionSchema.ID.make("ses_parent") })
          .where(eq(SessionTable.id, sessionID))
          .run()
        expect(yield* ScratchHorizon.sweep(db, { iris: [config()] }, born + 4 * DAY_MS)).toBe(0)
        yield* db
          .update(SessionTable)
          .set({ parent_id: null, time_archived: born + DAY_MS })
          .where(eq(SessionTable.id, sessionID))
          .run()
        expect(yield* ScratchHorizon.sweep(db, { iris: [config()] }, born + 4 * DAY_MS)).toBe(0)
        expect(yield* Effect.promise(() => Bun.file(stale).exists())).toBe(true)
      }),
    )
  })

  test("an interactive officer's scratch is cleaned like any other", async () => {
    await fixture((db, folder) =>
      Effect.gen(function* () {
        const stale = yield* Effect.promise(() => file(folder, "work.txt", born - 1))
        const roster = { iris: [config({ operationMode: "interactive" })] }
        expect(yield* ScratchHorizon.sweep(db, roster, born + 3 * DAY_MS)).toBe(1)
        expect(yield* ScratchHorizon.sweep(db, roster, born + 6 * DAY_MS)).toBe(1)
        expect(yield* Effect.promise(() => Bun.file(stale).exists())).toBe(false)
      }),
    )
  })

  test("a scratch file named in the officer's memo area survives every cycle", async () => {
    await fixture((db, folder) =>
      Effect.gen(function* () {
        const handoff = yield* Effect.promise(() => file(folder, "handoff.md", born - 1))
        const stale = yield* Effect.promise(() => file(folder, "probe.log", born - 1))
        yield* db
          .insert(SessionComponentTable)
          .values({
            session_id: sessionID,
            kind: "durable",
            component_id: "handoff",
            schema_version: 1,
            lifetime: "entity",
            value: { name: "handoff", value: "State and next steps: scratch/iris/handoff.md" },
            time_created: born,
            time_updated: born,
          })
          .run()
        const tick = (day: number) => ScratchHorizon.sweep(db, { iris: [config()] }, born + day * DAY_MS)
        expect(yield* tick(3)).toBe(1)
        expect(yield* tick(6)).toBe(1)
        expect(yield* Effect.promise(() => Bun.file(handoff).exists())).toBe(true)
        expect(yield* Effect.promise(() => Bun.file(stale).exists())).toBe(false)
      }),
    )
  })

  test("overlapping ticks serialize and clearing a chat cascades the timer state", async () => {
    await fixture((db, folder) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => file(folder, "old.txt", born - 1))
        const tick = ScratchHorizon.sweep(db, { iris: [config()] }, born + 3 * DAY_MS)
        const results = yield* Effect.all([tick, tick], { concurrency: 2 })
        expect(results.sort()).toEqual([0, 1])
        yield* db.delete(SessionTable).where(eq(SessionTable.id, sessionID)).run()
        expect(yield* db.select().from(ScratchHorizonTable).all()).toEqual([])
      }),
    )
  })

  test("the setting accepts positive whole days only", () => {
    for (const horizonDays of [0, -1, 1.5, Infinity, NaN, "3"]) expect(() => config({ horizonDays })).toThrow()
    expect(config({ horizonDays: 14 }).horizonDays).toBe(14)
  })
})
