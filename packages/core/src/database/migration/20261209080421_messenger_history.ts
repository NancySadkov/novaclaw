import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261209080421_messenger_history",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`messenger_message\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`account_id\` text NOT NULL,
          \`chat_id\` text NOT NULL,
          \`message_id\` text,
          \`sender_id\` text,
          \`author\` text,
          \`direction\` text NOT NULL,
          \`text\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(
        `CREATE UNIQUE INDEX \`messenger_message_delivery_idx\` ON \`messenger_message\` (\`account_id\`,\`chat_id\`,\`message_id\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`messenger_message_chat_idx\` ON \`messenger_message\` (\`account_id\`,\`chat_id\`,\`at\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`messenger_message_sender_idx\` ON \`messenger_message\` (\`account_id\`,\`sender_id\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
