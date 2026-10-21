import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260817222746_add_succession_cosignature",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`DROP TABLE IF EXISTS \`community_succession\`;`)
      yield* tx.run(`
        CREATE TABLE \`community_succession\` (
          \`network_id\` text PRIMARY KEY,
          \`successor_id\` text NOT NULL,
          \`claimed_at\` integer NOT NULL,
          \`signature\` text NOT NULL,
          \`successor_signature\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
    })
  },
} satisfies DatabaseMigration.Migration
