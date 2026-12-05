import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261130222843_train_epochs_and_validation",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`epochs\` integer;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`validation_loss\` real;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`epochs\` integer;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`continues\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
