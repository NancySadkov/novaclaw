import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261216113133_train_plan_settings_to_genome",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`no_think_share\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`epochs\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`erase_identity\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`test_after\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`unlearn\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`unlearn_phrases\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
