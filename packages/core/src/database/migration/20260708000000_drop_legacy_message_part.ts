import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260708000000_drop_legacy_message_part",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`DROP INDEX IF EXISTS \`part_message_id_id_idx\`;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`part_session_idx\`;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`message_session_time_created_id_idx\`;`)
      yield* tx.run(`DROP TABLE IF EXISTS \`part\`;`)
      yield* tx.run(`DROP TABLE IF EXISTS \`message\`;`)
      yield* tx.run(`DROP TABLE IF EXISTS \`session_share\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
