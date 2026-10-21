import { describe, expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { SqlClient as SqlClientService } from "effect/unstable/sql/SqlClient"
import { DatabaseMigration } from "@novaclaw/core/database/migration"
import { migrations } from "@novaclaw/core/database/migration.gen"
import schema from "@novaclaw/core/database/schema.gen"


const run = <A, E>(effect: Effect.Effect<A, E, SqlClientService>) =>
  Effect.runPromise(
    effect.pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
  )

const makeDb = EffectDrizzleSqlite.makeWithDefaults()

type Db = EffectDrizzleSqlite.EffectSQLiteDatabase

type Shape = {
  objects: string[]
  columns: Record<string, string[]>
  indexes: Record<string, string[]>
  foreignKeys: Record<string, string[]>
}

const BOOKKEEPING = new Set(["migration", "__drizzle_migrations"])

const readShape = (db: Db) =>
  Effect.gen(function* () {
    const master = yield* db.all<{ type: string; name: string; tbl_name: string }>(
      sql`SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`,
    )
    const relevant = master.filter((row) => !BOOKKEEPING.has(row.tbl_name))
    const shape: Shape = {
      objects: relevant.map((row) => `${row.type} ${row.name} on ${row.tbl_name}`).sort(),
      columns: {},
      indexes: {},
      foreignKeys: {},
    }

    for (const table of relevant.filter((row) => row.type === "table").map((row) => row.name)) {
      const columns = yield* db.all<{
        name: string
        type: string
        notnull: number
        dflt_value: string | null
        pk: number
      }>(sql`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(${table})`)
      shape.columns[table] = columns
        .map((col) => `${col.name} ${col.type} notnull=${col.notnull} default=${col.dflt_value ?? "-"} pk=${col.pk}`)
        .sort()

      const list = yield* db.all<{ name: string; unique: number; origin: string; partial: number }>(
        sql`SELECT name, "unique", origin, partial FROM pragma_index_list(${table})`,
      )
      const indexes: string[] = []
      for (const index of list) {
        const info = yield* db.all<{ name: string | null }>(
          sql`SELECT name FROM pragma_index_info(${index.name}) ORDER BY seqno`,
        )
        const name = index.name.startsWith("sqlite_autoindex_") ? `<auto ${index.origin}>` : index.name
        const columnList = info.map((column) => column.name ?? "<expr>").join(",")
        indexes.push(`${name} unique=${index.unique} partial=${index.partial} (${columnList})`)
      }
      shape.indexes[table] = indexes.sort()

      const foreignKeys = yield* db.all<{
        table: string
        from: string
        to: string | null
        on_update: string
        on_delete: string
      }>(sql`SELECT "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(${table})`)
      shape.foreignKeys[table] = foreignKeys
        .map((fk) => `${fk.from} -> ${fk.table}.${fk.to ?? "<rowid>"} update=${fk.on_update} delete=${fk.on_delete}`)
        .sort()
    }

    return shape
  })

const shapeOf = (apply: (db: Db) => Effect.Effect<unknown, unknown, never>) =>
  run(
    Effect.gen(function* () {
      const db = yield* makeDb
      yield* apply(db)
      return yield* readShape(db)
    }),
  )

const applyFresh = (db: Db) => db.transaction((tx) => schema.up(tx))

const applyChain = (db: Db) => DatabaseMigration.applyOnly(db, migrations)

const FRESH = "fresh-only"
const CHAIN = "chain-only"

const onlyIn = (side: string, label: string, left: string[], right: string[]) => {
  const other = new Set(right)
  return left.filter((entry) => !other.has(entry)).map((entry) => `${side} | ${label} | ${entry}`)
}

const differences = (fresh: Shape, chain: Shape) => {
  const out = [
    ...onlyIn(FRESH, "object", fresh.objects, chain.objects),
    ...onlyIn(CHAIN, "object", chain.objects, fresh.objects),
  ]
  for (const table of [...new Set([...Object.keys(fresh.columns), ...Object.keys(chain.columns)])].sort()) {
    if (!(table in fresh.columns) || !(table in chain.columns)) continue
    out.push(
      ...onlyIn(FRESH, `${table} column`, fresh.columns[table], chain.columns[table]),
      ...onlyIn(CHAIN, `${table} column`, chain.columns[table], fresh.columns[table]),
      ...onlyIn(FRESH, `${table} index`, fresh.indexes[table], chain.indexes[table]),
      ...onlyIn(CHAIN, `${table} index`, chain.indexes[table], fresh.indexes[table]),
      ...onlyIn(FRESH, `${table} foreign key`, fresh.foreignKeys[table], chain.foreignKeys[table]),
      ...onlyIn(CHAIN, `${table} foreign key`, chain.foreignKeys[table], fresh.foreignKeys[table]),
    )
  }
  return out
}

const KNOWN_DIVERGENCES = [
  "fresh-only | account_state column | id INTEGER notnull=0 default=- pk=1",
  "chain-only | account_state column | id INTEGER notnull=1 default=- pk=1",
]

let cached: Promise<{ fresh: Shape; chain: Shape }> | undefined
const shapes = () =>
  (cached ??= Promise.all([shapeOf(applyFresh), shapeOf(applyChain)]).then(([fresh, chain]) => ({ fresh, chain })))

describe("schema equivalence", () => {
  test("both paths actually built a database", async () => {
    const { fresh, chain } = await shapes()
    expect(Object.keys(fresh.columns).length).toBeGreaterThan(30)
    expect(Object.keys(chain.columns).length).toBeGreaterThan(30)
    expect(Object.keys(fresh.columns)).toContain("session")
    expect(Object.keys(chain.columns)).toContain("session")
    expect(fresh.columns["session"].length).toBeGreaterThan(30)
    expect(chain.columns["session"].length).toBeGreaterThan(30)
    expect(fresh.indexes["session"].length).toBeGreaterThan(0)
    expect(chain.indexes["session"].length).toBeGreaterThan(0)
    expect(Object.values(fresh.foreignKeys).flat().length).toBeGreaterThan(0)
    expect(Object.values(chain.foreignKeys).flat().length).toBeGreaterThan(0)
  })

  test("a fresh install and the migration chain produce the same schema", async () => {
    const { fresh, chain } = await shapes()
    const known = new Set(KNOWN_DIVERGENCES)
    const unexpected = differences(fresh, chain).filter((line) => !known.has(line))
    expect(unexpected.join("\n")).toBe("")
  })

  test("every known divergence is still real", async () => {
    const { fresh, chain } = await shapes()
    const observed = new Set(differences(fresh, chain))
    const stale = KNOWN_DIVERGENCES.filter((line) => !observed.has(line))
    expect(stale.join("\n")).toBe("")
  })
})
