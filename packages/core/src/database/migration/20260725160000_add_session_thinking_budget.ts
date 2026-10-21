import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260725160000_add_session_thinking_budget",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`session\` ADD \`thinking_budget\` integer;`)
    })
  },
} satisfies DatabaseMigration.Migration
