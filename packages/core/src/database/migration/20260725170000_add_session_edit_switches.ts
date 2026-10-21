import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260725170000_add_session_edit_switches",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`session\` ADD \`surgical_edits\` integer;`)
      yield* tx.run(`ALTER TABLE \`session\` ADD \`ask_before_changes\` integer;`)
    })
  },
} satisfies DatabaseMigration.Migration
