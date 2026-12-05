import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261122104433_agent_memory",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`agent_memo\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`agent\` text NOT NULL,
          \`text\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_memo_tag\` (
          \`memo\` integer NOT NULL,
          \`agent\` text NOT NULL,
          \`tag\` text NOT NULL,
          CONSTRAINT \`agent_memo_tag_pk\` PRIMARY KEY(\`memo\`, \`tag\`)
        );
      `)
      yield* tx.run(`CREATE INDEX \`agent_memo_agent_idx\` ON \`agent_memo\` (\`agent\`);`)
      yield* tx.run(`CREATE INDEX \`agent_memo_tag_agent_tag_idx\` ON \`agent_memo_tag\` (\`agent\`,\`tag\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
