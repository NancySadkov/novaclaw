import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261123082030_diary",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`agent_diary\` (
          \`agent\` text NOT NULL,
          \`day\` text NOT NULL,
          \`text\` text NOT NULL,
          \`created\` integer NOT NULL,
          \`updated\` integer NOT NULL,
          \`rewrite\` integer DEFAULT false NOT NULL,
          CONSTRAINT \`agent_diary_pk\` PRIMARY KEY(\`agent\`, \`day\`)
        );
      `)
      yield* tx.run(`
        INSERT INTO \`agent_diary\` (\`agent\`, \`day\`, \`text\`, \`created\`, \`updated\`, \`rewrite\`)
        SELECT \`agent\`, \`day\`, group_concat(\`line\`, ' '), min(\`at\`), max(\`at\`), 0
        FROM (
          SELECT
            \`agent\`,
            \`at\`,
            date(\`at\` / 1000, 'unixepoch', 'localtime') AS \`day\`,
            strftime('%H:%M:%S', \`at\` / 1000, 'unixepoch', 'localtime') || ' - ' || rtrim(trim(\`text\`), '.') || '.' AS \`line\`
          FROM \`agent_engram\`
          ORDER BY \`agent\`, \`at\`, \`id\`
        )
        GROUP BY \`agent\`, \`day\`;
      `)
      yield* tx.run(`DROP INDEX IF EXISTS \`agent_engram_agent_idx\`;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`agent_engram_tag_agent_tag_idx\`;`)
      yield* tx.run(`DROP TABLE \`agent_engram\`;`)
      yield* tx.run(`DROP TABLE \`agent_engram_tag\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
