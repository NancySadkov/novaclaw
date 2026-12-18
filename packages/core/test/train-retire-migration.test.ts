import { expect, test } from "bun:test"
import { Effect } from "effect"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { DatabaseMigration } from "@novaclaw/core/database/migration"
import { migrations } from "@novaclaw/core/database/migration.gen"
import retire from "@novaclaw/core/database/migration/20261208195602_train_retire_auto_dataset"

test("an upgraded store loses the written training sets and their runs, and keeps the genome, adapters and runs that trained", async () => {
  const before = migrations.slice(0, migrations.indexOf(retire))
  const rows = await Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* EffectDrizzleSqlite.makeWithDefaults()
      yield* DatabaseMigration.applyOnly(db, before)
      yield* db.run(
        `INSERT INTO train_plan (agent, model, enabled, adapter, genome_file, identity, memory_budget, trained_through, updated) VALUES ('agt_a', 'm', 1, 'elara-1', 'C:/g/elara.genome.json', '{"born":"2026-01-01"}', 500, '2026-12-01', 1)`,
      )
      yield* db.run(
        `INSERT INTO train_run (id, agent, model, kind, state, log, materials, covers_to, adapter, cancel_requested, attempt, started) VALUES ('tr_w', 'agt_a', 'm', 'write', 'succeeded', '', '[{"topic":"x","text":"y"}]', NULL, NULL, 0, 1, 1), ('tr_n', 'agt_a', 'm', 'nightly', 'succeeded', '', NULL, '2026-12-01', 'elara-1', 0, 1, 2)`,
      )
      yield* db.run(
        `INSERT INTO train_memory (id, agent, kind, from_day, to_day, path, examples, created) VALUES ('m1', 'agt_a', 'night', '2026-12-01', '2026-12-01', 'C:/m1.jsonl', 3, 1)`,
      )
      yield* DatabaseMigration.applyOnly(db, [retire])
      const columns = (table: string) =>
        db.all<{ name: string }>(`PRAGMA table_info(${table})`).pipe(Effect.map((all) => all.map((column) => column.name)))
      return {
        plan: yield* db.all("SELECT agent, adapter, genome_file FROM train_plan"),
        runs: yield* db.all("SELECT id, kind, adapter FROM train_run"),
        tables: yield* db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'train_memory'"),
        planColumns: yield* columns("train_plan"),
        runColumns: yield* columns("train_run"),
      }
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
  )
  expect(rows.plan).toEqual([{ agent: "agt_a", adapter: "elara-1", genome_file: "C:/g/elara.genome.json" }])
  expect(rows.runs).toEqual([{ id: "tr_n", kind: "nightly", adapter: "elara-1" }])
  expect(rows.tables).toEqual([])
  expect(rows.planColumns.filter((name) => ["identity", "memory_budget", "trained_through", "experienced_until"].includes(name))).toEqual([])
  expect(rows.runColumns.filter((name) => ["materials", "covers_from", "covers_to", "probe"].includes(name))).toEqual([])
})
