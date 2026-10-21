import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261020112445_compaction_request_mode",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`session_compaction_request\` ADD \`mode\` text DEFAULT 'fold' NOT NULL;`)
    })
  },
} satisfies DatabaseMigration.Migration
