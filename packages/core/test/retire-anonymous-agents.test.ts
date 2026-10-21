import { describe, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { Effect, Exit } from "effect"
import type { SqlClient as SqlClientService } from "effect/unstable/sql/SqlClient"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { DatabaseMigration } from "@novaclaw/core/database/migration"
import retireAnonymousAgents from "@novaclaw/core/database/migration/20260927201500_retire_the_anonymous_agents"

const run = <A, E>(effect: Effect.Effect<A, E, SqlClientService>) =>
  Effect.runPromise(
    effect.pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
  )

const makeDb = EffectDrizzleSqlite.makeWithDefaults()

const legacyInstance = Effect.gen(function* () {
  const db = yield* makeDb
  yield* db.run(sql`
    CREATE TABLE session (
      id text PRIMARY KEY,
      agent text,
      parent_id text,
      time_archived integer,
      time_created integer NOT NULL DEFAULT 0
    )
  `)
  yield* db.run(sql`CREATE TABLE agent_config (name text PRIMARY KEY, layers text NOT NULL, time_created integer NOT NULL DEFAULT 0)`)
  yield* db.run(sql`CREATE TABLE agent_retirement (id integer PRIMARY KEY AUTOINCREMENT, agent text NOT NULL, retired_at integer NOT NULL)`)
  yield* db.run(sql`CREATE TABLE session_message (id text PRIMARY KEY, type text NOT NULL, data text, time_created integer NOT NULL DEFAULT 0)`)
  yield* db.run(sql`
    CREATE UNIQUE INDEX session_agent_live_root_idx ON session (agent)
    WHERE parent_id IS NULL AND time_archived IS NULL AND agent IS NOT NULL AND agent NOT IN ('build', 'plan')
  `)
  yield* db.run(sql`
    INSERT INTO session (id, agent, parent_id, time_archived, time_created) VALUES
      ('b1', 'build', NULL, NULL, 10),
      ('b2', 'build', NULL, NULL, 20),
      ('b3', 'build', NULL, NULL, 30),
      ('p1', 'plan',  NULL, NULL, 15),
      ('p2', 'plan',  NULL, NULL, 25),
      ('b_old', 'build', NULL, 999, 5),
      ('nova1', 'nova', NULL, NULL, 40),
      ('w1', 'nova', 'b1', NULL, 50),
      ('w2', 'nova', 'p1', NULL, 60)
  `)
  yield* db.run(sql`INSERT INTO agent_config (name, layers, time_created) VALUES ('build', '[]', 1), ('plan', '[]', 1), ('daedalus', '[]', 1)`)
  yield* db.run(sql`INSERT INTO session_message (id, type, data, time_created) VALUES ('m1', 'colleague', '{"sender":"build"}', 70)`)
  return db
})

describe("retiring the anonymous agents", () => {
  test("🔴 every live posture root is ARCHIVED — recoverable, not deleted, not reassigned", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* legacyInstance
        yield* DatabaseMigration.applyOnly(db, [retireAnonymousAgents])

        const rows = yield* db.all<{ id: string; time_archived: number | null }>(
          sql`SELECT id, time_archived FROM session ORDER BY id`,
        )
        const archived = new Map(rows.map((row) => [row.id, row.time_archived]))
        for (const id of ["b1", "b2", "b3", "p1", "p2"])
          expect(archived.get(id), `${id} is still a live session`).not.toBeNull()
        expect(rows).toHaveLength(9)
        expect(archived.get("nova1")).toBeNull()
        expect(archived.get("b_old")).toBe(999)
      }),
    )
  })

  test("🔴 a posture is no longer EXEMPT — the index now holds it to one live root", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* legacyInstance
        yield* DatabaseMigration.applyOnly(db, [retireAnonymousAgents])
        yield* db.run(sql`INSERT INTO session (id, agent, parent_id, time_archived, time_created) VALUES ('b4', 'build', NULL, NULL, 70)`)
        const refused = yield* Effect.exit(
          db.run(sql`INSERT INTO session (id, agent, parent_id, time_archived, time_created) VALUES ('b5', 'build', NULL, NULL, 80)`),
        )
        expect(Exit.isFailure(refused), "a SECOND live build root was accepted").toBe(true)
        expect(yield* db.all(sql`SELECT count(*) AS n FROM session WHERE agent = 'build' AND parent_id IS NULL AND time_archived IS NULL`)).toEqual([{ n: 1 }])
      }),
    )
  })

  test("a COLLEAGUE's live root is still one, and still enforced", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* legacyInstance
        yield* DatabaseMigration.applyOnly(db, [retireAnonymousAgents])
        const refused = yield* Effect.exit(
          db.run(sql`INSERT INTO session (id, agent, parent_id, time_archived, time_created) VALUES ('nova2', 'nova', NULL, NULL, 70)`),
        )
        expect(Exit.isFailure(refused), "a second live nova root was accepted").toBe(true)
        expect(yield* db.all(sql`SELECT count(*) AS n FROM session WHERE agent = 'nova' AND parent_id IS NULL AND time_archived IS NULL`)).toEqual([{ n: 1 }])
        yield* db.run(sql`INSERT INTO session (id, agent, parent_id, time_archived, time_created) VALUES ('w3', 'nova', 'nova1', NULL, 80)`)
        expect(yield* db.all(sql`SELECT count(*) AS n FROM session WHERE agent = 'nova'`)).toEqual([{ n: 4 }])
      }),
    )
  })

  test("🔴 the stored agent rows are DELETED, and a colleague's are not", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* legacyInstance
        yield* DatabaseMigration.applyOnly(db, [retireAnonymousAgents])
        const rows = yield* db.all<{ name: string }>(sql`SELECT name FROM agent_config ORDER BY name`)
        expect(rows.map((row) => row.name)).toEqual(["daedalus"])
      }),
    )
  })

  test("both ids land in the retirement ledger, dated by their newest evidence", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* legacyInstance
        yield* DatabaseMigration.applyOnly(db, [retireAnonymousAgents])
        const rows = yield* db.all<{ agent: string; retired_at: number }>(
          sql`SELECT agent, retired_at FROM agent_retirement ORDER BY agent`,
        )
        expect(rows).toEqual([
          { agent: "build", retired_at: 70 },
          { agent: "plan", retired_at: 25 },
        ])
      }),
    )
  })

  test("it is IDEMPOTENT — a second run neither throws nor un-archives anything", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* legacyInstance
        yield* DatabaseMigration.applyOnly(db, [retireAnonymousAgents])
        const first = yield* db.all<{ id: string; time_archived: number | null }>(sql`SELECT id, time_archived FROM session WHERE id = 'b1'`)
        yield* DatabaseMigration.applyOnly(db, [retireAnonymousAgents])
        const second = yield* db.all<{ id: string; time_archived: number | null }>(sql`SELECT id, time_archived FROM session WHERE id = 'b1'`)
        expect(second).toEqual(first)
        expect(second[0]?.time_archived).not.toBeNull()
        expect(yield* db.all(sql`SELECT count(*) AS n FROM agent_retirement`)).toEqual([{ n: 2 }])
      }),
    )
  })
})
