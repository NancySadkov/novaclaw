import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261116173725_client_state",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`client_state\` (
          \`scope\` text NOT NULL,
          \`key\` text NOT NULL,
          \`value\` text NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`client_state_pk\` PRIMARY KEY(\`scope\`, \`key\`)
        );
      `)
    })
  },
} satisfies DatabaseMigration.Migration
