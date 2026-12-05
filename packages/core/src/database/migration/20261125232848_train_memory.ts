import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261125232848_train_memory",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`train_memory\` (
          \`id\` text PRIMARY KEY,
          \`agent\` text NOT NULL,
          \`run\` text,
          \`kind\` text NOT NULL,
          \`from_day\` text NOT NULL,
          \`to_day\` text NOT NULL,
          \`path\` text NOT NULL,
          \`examples\` integer NOT NULL,
          \`edits\` text,
          \`folded_into\` text,
          \`created\` integer NOT NULL
        );
      `)
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`memory_budget\` integer;`)
      yield* tx.run(`CREATE INDEX \`train_memory_agent_idx\` ON \`train_memory\` (\`agent\`,\`from_day\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
