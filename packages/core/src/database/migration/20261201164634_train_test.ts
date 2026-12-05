import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261201164634_train_test",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`test_after\` integer DEFAULT false NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`test_target\` text;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`benchmark\` text;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`score\` real;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`score_of\` integer;`)
    })
  },
} satisfies DatabaseMigration.Migration
