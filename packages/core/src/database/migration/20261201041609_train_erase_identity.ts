import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261201041609_train_erase_identity",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`erase_identity\` integer DEFAULT false NOT NULL;`)
    })
  },
} satisfies DatabaseMigration.Migration
