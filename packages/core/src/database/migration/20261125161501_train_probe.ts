import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261125161501_train_probe",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`probe\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
