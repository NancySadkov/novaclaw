import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261124121602_agent_reminder",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`agent_reminder\` (
          \`agent\` text NOT NULL,
          \`id\` integer NOT NULL,
          \`session_id\` text NOT NULL,
          \`kind\` text NOT NULL,
          \`description\` text NOT NULL,
          \`every_seconds\` integer,
          \`repeat\` text,
          \`anchor_day\` integer,
          \`due_at\` integer NOT NULL,
          \`state\` text NOT NULL,
          \`created\` integer NOT NULL,
          \`fired_at\` integer,
          CONSTRAINT \`agent_reminder_pk\` PRIMARY KEY(\`agent\`, \`id\`)
        );
      `)
      yield* tx.run(`CREATE INDEX \`agent_reminder_due_idx\` ON \`agent_reminder\` (\`state\`,\`due_at\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
