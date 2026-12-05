import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261126210726_train_lora",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`hold\` integer DEFAULT false NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`candidate\` text;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`self_access\` integer DEFAULT true NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`baked\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
