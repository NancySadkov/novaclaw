import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261217143156_session_token_trace",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`session_token_trace\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`session_id\` text NOT NULL,
          \`message_id\` text NOT NULL,
          \`channel\` text NOT NULL,
          \`scores\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(`CREATE INDEX \`session_token_trace_session_idx\` ON \`session_token_trace\` (\`session_id\`);`)
      yield* tx.run(`CREATE INDEX \`session_token_trace_message_idx\` ON \`session_token_trace\` (\`message_id\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
