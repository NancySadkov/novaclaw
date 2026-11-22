import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261119180746_session_sense",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`session_sense\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`session_id\` text NOT NULL,
          \`source\` text NOT NULL,
          \`text\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(`CREATE INDEX \`session_sense_session_idx\` ON \`session_sense\` (\`session_id\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
