import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261130183707_pale_rachel_grey",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`dataset_file\` text;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`dataset_hash\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
