import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261208195602_train_retire_auto_dataset",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`DELETE FROM \`train_run\` WHERE \`kind\` = 'write';`)
      yield* tx.run(`DROP INDEX IF EXISTS \`train_memory_agent_idx\`;`)
      yield* tx.run(`DROP TABLE \`train_memory\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`trained_through\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`experienced_until\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`identity\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`memory_budget\`;`)
      yield* tx.run(`ALTER TABLE \`train_run\` DROP COLUMN \`covers_from\`;`)
      yield* tx.run(`ALTER TABLE \`train_run\` DROP COLUMN \`covers_to\`;`)
      yield* tx.run(`ALTER TABLE \`train_run\` DROP COLUMN \`materials\`;`)
      yield* tx.run(`ALTER TABLE \`train_run\` DROP COLUMN \`probe\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
