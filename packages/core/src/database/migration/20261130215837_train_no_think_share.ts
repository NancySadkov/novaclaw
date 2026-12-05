import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261130215837_train_no_think_share",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`no_think_share\` integer;`)
    })
  },
} satisfies DatabaseMigration.Migration
