import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261020100813_session_message_prefix_fingerprint_index",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(
        `CREATE INDEX \`session_message_prefix_fingerprint_idx\` ON \`session_message\` (\`session_id\`,\`seq\`,\`type\`,\`time_updated\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
