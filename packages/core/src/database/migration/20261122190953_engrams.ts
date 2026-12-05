import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261122190953_engrams",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`agent_engram\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`agent\` text NOT NULL,
          \`text\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_engram_tag\` (
          \`engram\` integer NOT NULL,
          \`agent\` text NOT NULL,
          \`tag\` text NOT NULL,
          CONSTRAINT \`agent_engram_tag_pk\` PRIMARY KEY(\`engram\`, \`tag\`)
        );
      `)
      yield* tx.run(`CREATE INDEX \`agent_engram_agent_idx\` ON \`agent_engram\` (\`agent\`);`)
      yield* tx.run(`CREATE INDEX \`agent_engram_tag_agent_tag_idx\` ON \`agent_engram_tag\` (\`agent\`,\`tag\`);`)
      yield* tx.run(`INSERT INTO \`agent_engram\` (\`id\`, \`agent\`, \`text\`, \`at\`) SELECT \`id\`, \`agent\`, \`text\`, \`at\` FROM \`agent_memo\`;`)
      yield* tx.run(
        `INSERT INTO \`agent_engram_tag\` (\`engram\`, \`agent\`, \`tag\`) SELECT \`memo\`, \`agent\`, \`tag\` FROM \`agent_memo_tag\`;`,
      )
      yield* tx.run(`DROP INDEX IF EXISTS \`agent_memo_agent_idx\`;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`agent_memo_tag_agent_tag_idx\`;`)
      yield* tx.run(`DROP TABLE \`agent_memo\`;`)
      yield* tx.run(`DROP TABLE \`agent_memo_tag\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
