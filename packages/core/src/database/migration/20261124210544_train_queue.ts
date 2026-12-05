import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261124210544_train_queue",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`materials\` text;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`cancel_requested\` integer DEFAULT false NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`attempt\` integer DEFAULT 1 NOT NULL;`)
      yield* tx.run(`CREATE INDEX \`train_run_state_idx\` ON \`train_run\` (\`state\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
