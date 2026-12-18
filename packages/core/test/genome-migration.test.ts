import { expect, test } from "bun:test"
import { Effect } from "effect"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { DatabaseMigration } from "@novaclaw/core/database/migration"
import { migrations } from "@novaclaw/core/database/migration.gen"
import genome from "@novaclaw/core/database/migration/20261208121954_genome"

test("an upgraded store keeps the chosen dataset as the genome, the run's set as its epoch, and pipeline marks renamed", async () => {
  const before = migrations.slice(0, migrations.indexOf(genome))
  const rows = await Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* EffectDrizzleSqlite.makeWithDefaults()
      yield* DatabaseMigration.applyOnly(db, before)
      yield* db.run(
        `INSERT INTO train_plan (agent, model, sleep_at, enabled, dataset_file, dataset_hash, persona_file, updated) VALUES ('agt_a', 'm', '03:00', 1, 'C:/sets/elara.json', 'abc', 'old.persona.json', 1)`,
      )
      yield* db.run(
        `INSERT INTO train_run (id, agent, model, kind, state, log, materials, cancel_requested, attempt, started, dataset) VALUES ('tr_1', 'agt_a', 'm', 'nightly', 'succeeded', '', '[]', 0, 1, 1, 'C:/runs/tr_1.jsonl')`,
      )
      yield* db.run(
        `INSERT INTO train_pipeline (model, definition, updated) VALUES ('m', '{"train":"train.sh #<DATASET> #<DATASET_NAME>"}', 1)`,
      )
      yield* DatabaseMigration.applyOnly(db, [genome])
      return {
        plan: yield* db.all("SELECT genome_file, genome_hash FROM train_plan"),
        run: yield* db.all("SELECT epoch FROM train_run"),
        pipeline: yield* db.all("SELECT definition FROM train_pipeline"),
        planColumns: (yield* db.all<{ name: string }>("PRAGMA table_info(train_plan)")).map((column) => column.name),
      }
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Effect.scoped),
  )
  expect(rows.plan).toEqual([{ genome_file: "C:/sets/elara.json", genome_hash: "abc" }])
  expect(rows.run).toEqual([{ epoch: "C:/runs/tr_1.jsonl" }])
  expect(rows.pipeline).toEqual([{ definition: '{"train":"train.sh #<EPOCH_FILE> #<EPOCH_FILE_NAME>"}' }])
  expect(rows.planColumns.filter((name) => /dataset|persona/.test(name))).toEqual([])
})
