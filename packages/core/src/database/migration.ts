export * as DatabaseMigration from "./migration"

import { sql } from "drizzle-orm"
import { Effect, Semaphore } from "effect"
import type { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { migrations } from "./migration.gen"
import schema from "./schema.gen"
import { Sqlite } from "./sqlite"

type Database = EffectDrizzleSqlite.EffectSQLiteDatabase
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0]
const lock = Semaphore.makeUnsafe(1)

export type Migration = {
  id: string
  up: (tx: Transaction) => Effect.Effect<void, unknown>
}

export function apply(db: Database) {
  return lock.withPermit(
    Effect.gen(function* () {
      if (process.env.NOVACLAW_SKIP_MIGRATE === "1" && (yield* upToDate(db))) return
      Sqlite.enterMigration()
      yield* db.transaction(
        () =>
          Effect.gen(function* () {
            const objects = yield* db.all<{ name: string }>(
              sql`SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'`,
            )
            if (objects.some((object) => object.name === "session")) return yield* applyOnly(db, migrations)
            if (objects.length > 0) return yield* Effect.die("Database is not empty and has no session table")
            yield* db.transaction((tx) =>
              Effect.gen(function* () {
                yield* schema.up(tx)
                yield* tx.run(
                  sql`CREATE TABLE ${sql.identifier("migration")} (id TEXT PRIMARY KEY, time_completed INTEGER NOT NULL)`,
                )
                yield* Effect.forEach(migrations, (migration) =>
                  tx.run(
                    sql`INSERT INTO ${sql.identifier("migration")} (id, time_completed) VALUES (${migration.id}, ${Date.now()})`,
                  ),
                )
              }),
            )
          }),
        { behavior: "immediate" },
      ).pipe(Effect.ensuring(Effect.sync(() => Sqlite.exitMigration())))
    }),
  )
}

const upToDate = (db: Database) =>
  Effect.gen(function* () {
    const objects = yield* db.all<{ name: string }>(
      sql`SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'`,
    )
    if (!objects.some((object) => object.name === "session")) {
      if (objects.length > 0) return yield* Effect.die("Database is not empty and has no session table")
      return false
    }
    const recorded = yield* db
      .all<{ id: string }>(sql`SELECT id FROM ${sql.identifier("migration")}`)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<{ id: string }>))
    const done = new Set(recorded.map((row) => row.id))
    return migrations.every((migration) => done.has(migration.id))
  })

export function applyOnly(db: Database, input: Migration[]) {
  return Effect.gen(function* () {
    yield* db.run(
      sql`CREATE TABLE IF NOT EXISTS ${sql.identifier("migration")} (id TEXT PRIMARY KEY, time_completed INTEGER NOT NULL)`,
    )
    let completed = new Set(
      (yield* db.all<{ id: string }>(sql`SELECT id FROM ${sql.identifier("migration")}`)).map((row) => row.id),
    )
    if (completed.size === 0) {
      if (
        yield* db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${"__drizzle_migrations"}`)
      ) {
        yield* db.run(sql`
          INSERT OR IGNORE INTO ${sql.identifier("migration")} (id, time_completed)
          SELECT name, ${Date.now()}
          FROM ${sql.identifier("__drizzle_migrations")}
          WHERE name IS NOT NULL
        `)
        completed = new Set(
          (yield* db.all<{ id: string }>(sql`SELECT id FROM ${sql.identifier("migration")}`)).map((row) => row.id),
        )
      }
    }

    for (const migration of input) {
      if (completed.has(migration.id)) continue
      yield* db.transaction((tx) =>
        Effect.gen(function* () {
          yield* migration.up(tx)
          yield* tx.run(
            sql`INSERT INTO ${sql.identifier("migration")} (id, time_completed) VALUES (${migration.id}, ${Date.now()})`,
          )
        }),
      )
    }
  })
}
