import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260725140000_add_web_host_budget",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`web_host_budget\` (
          \`host\` text PRIMARY KEY,
          \`day\` text NOT NULL,
          \`count\` integer DEFAULT 0 NOT NULL,
          \`tokens\` real DEFAULT 0 NOT NULL,
          \`updated_at\` integer NOT NULL
        );
      `)
    })
  },
} satisfies DatabaseMigration.Migration
