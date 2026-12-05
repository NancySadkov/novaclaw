import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261204102040_train_unlearn",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`unlearn\` integer DEFAULT false NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`unlearn_phrases\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
