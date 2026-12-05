import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261128121813_train_persona_source",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`persona_file\` text;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`persona_at\` integer;`)
    })
  },
} satisfies DatabaseMigration.Migration
