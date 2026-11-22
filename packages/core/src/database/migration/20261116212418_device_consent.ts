import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261116212418_device_consent",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`device_consent\` (
          \`key\` text PRIMARY KEY,
          \`label\` text NOT NULL,
          \`platform\` text NOT NULL,
          \`disabled\` text NOT NULL,
          \`disclosed_at\` integer,
          \`time_seen\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
    })
  },
} satisfies DatabaseMigration.Migration
