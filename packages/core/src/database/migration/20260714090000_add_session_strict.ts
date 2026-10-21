import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260714090000_add_session_strict",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`session\` ADD \`strict\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
