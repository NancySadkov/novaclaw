import { describe, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { SqlClient as SqlClientService } from "effect/unstable/sql/SqlClient"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { DatabaseMigration } from "@novaclaw/core/database/migration"
import retireColleague from "@novaclaw/core/database/migration/20260928093000_colleague_is_always_reachable"
import { AgentPlugin } from "@novaclaw/core/plugin/agent"
import { PermissionV2 } from "@novaclaw/core/permission"

const run = <A, E>(effect: Effect.Effect<A, E, SqlClientService>) =>
  Effect.runPromise(
    effect.pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
  )

const makeDb = EffectDrizzleSqlite.makeWithDefaults()

const store = Effect.gen(function* () {
  const db = yield* makeDb
  yield* db.run(sql`CREATE TABLE agent_config (name text PRIMARY KEY, layers text NOT NULL, time_created integer NOT NULL DEFAULT 0)`)
  return db
})

const put = (layers: unknown) => JSON.stringify([layers])

const rulesIn = (layers: string) =>
  (JSON.parse(layers) as { permissions?: { action: string; effect: string; resource: string }[] }[]).flatMap(
    (layer) => layer.permissions ?? [],
  )

const rulesOf = (db: { all: (q: never) => unknown }, name: string) =>
  Effect.gen(function* () {
    const row = yield* (db as { all: (q: unknown) => Effect.Effect<Array<{ layers: string }>, unknown, never> }).all(
      sql`SELECT layers FROM agent_config WHERE name = ${name}`,
    )
    return rulesIn(row[0]!.layers)
  })

describe("a stored `colleague` rule is not a dial", () => {
  test("🔴 a stored DENY is removed — this is the one that withheld the tool from Sopitis", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* store
        yield* db.run(
          sql`INSERT INTO agent_config (name, layers) VALUES ('sopitis', ${put({
            permissions: [
              { action: "read", resource: "*", effect: "allow" },
              { action: "plan_enter", resource: "*", effect: "deny" },
              { action: "colleague", resource: "*", effect: "deny" },
            ],
          })})`,
        )
        yield* DatabaseMigration.applyOnly(db, [retireColleague])
        const left = yield* rulesOf(db, "sopitis")
        expect(left.map((rule) => rule.action), "the deny survived").not.toContain("colleague")
        expect(left).toContainEqual({ action: "read", resource: "*", effect: "allow" })
        expect(left).toContainEqual({ action: "plan_enter", resource: "*", effect: "deny" })
        expect(left).toHaveLength(2)
      }),
    )
  })

  test("a redundant stored ALLOW goes too — the floor is the single source", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* store
        yield* db.run(
          sql`INSERT INTO agent_config (name, layers) VALUES ('geryon', ${put({
            permissions: [
              { action: "read", resource: "*", effect: "allow" },
              { action: "colleague", resource: "*", effect: "allow" },
            ],
          })})`,
        )
        yield* DatabaseMigration.applyOnly(db, [retireColleague])
        const left = yield* rulesOf(db, "geryon")
        expect(left.map((rule) => rule.action)).not.toContain("colleague")
        expect(left).toHaveLength(1)
      }),
    )
  })

  test("a layer with NO permissions array survives — the common shape, and json_each raises on it", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* store
        yield* db.run(
          sql`INSERT INTO agent_config (name, layers) VALUES ('myron', ${put({ shortChat: true })})`,
        )
        yield* db.run(
          sql`INSERT INTO agent_config (name, layers) VALUES ('nova', ${put({})})`,
        )
        yield* DatabaseMigration.applyOnly(db, [retireColleague])
        for (const name of ["myron", "nova"]) {
          const row = yield* db.all<{ layers: string }>(
            sql`SELECT layers FROM agent_config WHERE name = ${name}`,
          )
          expect(row, `${name} lost its row`).toHaveLength(1)
          expect(JSON.parse(row[0]!.layers), `${name} layer was mangled`).toEqual(
            JSON.parse(JSON.stringify([name === "myron" ? { shortChat: true } : {}])),
          )
        }
      }),
    )
  })

  test("it is IDEMPOTENT — a second run is a no-op, not a second rewrite", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* store
        yield* db.run(
          sql`INSERT INTO agent_config (name, layers) VALUES ('sopitis', ${put({
            permissions: [
              { action: "read", resource: "*", effect: "allow" },
              { action: "colleague", resource: "*", effect: "deny" },
            ],
          })})`,
        )
        yield* DatabaseMigration.applyOnly(db, [retireColleague])
        const first = yield* db.all<{ layers: string }>(sql`SELECT layers FROM agent_config`)
        yield* DatabaseMigration.applyOnly(db, [retireColleague])
        expect(yield* db.all<{ layers: string }>(sql`SELECT layers FROM agent_config`)).toEqual(first)
      }),
    )
  })

  test("🔴 and the floor really does grant it to a non-officer — the half the migration depends on", () => {
    const floor = AgentPlugin.floor({ scratchDirs: [], officer: false })
    expect(PermissionV2.evaluate("colleague", "*", floor).effect).toBe("allow")
  })
})
