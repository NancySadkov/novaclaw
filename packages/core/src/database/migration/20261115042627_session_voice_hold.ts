import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261115042627_session_voice_hold",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`session_voice_hold\` (
          \`session_id\` text PRIMARY KEY,
          \`until\` integer NOT NULL
        );
      `)
    })
  },
} satisfies DatabaseMigration.Migration
