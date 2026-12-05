import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261125163654_diary_earlier",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`agent_diary_earlier\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`agent\` text NOT NULL,
          \`day\` text NOT NULL,
          \`text\` text NOT NULL,
          \`kind\` text NOT NULL,
          \`replaced\` integer NOT NULL
        );
      `)
      yield* tx.run(
        `CREATE INDEX \`agent_diary_earlier_agent_day_idx\` ON \`agent_diary_earlier\` (\`agent\`,\`day\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
