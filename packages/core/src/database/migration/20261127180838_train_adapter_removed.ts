import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261127180838_train_adapter_removed",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`adapter_removed\` integer DEFAULT false NOT NULL;`)
    })
  },
} satisfies DatabaseMigration.Migration
