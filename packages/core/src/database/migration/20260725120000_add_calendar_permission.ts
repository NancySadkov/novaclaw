import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260725120000_add_calendar_permission",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`calendar_schedule\` ADD \`permission_mode\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
