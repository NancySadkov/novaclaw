import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261205025029_session_restraint",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`session_restraint\` (
          \`session_id\` text PRIMARY KEY,
          \`held\` integer DEFAULT false NOT NULL,
          \`muted\` integer DEFAULT false NOT NULL,
          \`updated_at\` integer NOT NULL
        );
      `)
    })
  },
} satisfies DatabaseMigration.Migration
