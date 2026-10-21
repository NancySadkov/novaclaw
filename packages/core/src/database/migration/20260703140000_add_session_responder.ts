import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260703140000_add_session_responder",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`session\` ADD \`responder\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
