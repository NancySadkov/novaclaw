import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260905110000_calendar_fire_outcome",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`calendar_fire\` ADD COLUMN \`outcome\` text NOT NULL DEFAULT 'pending';`)
      yield* tx.run(`UPDATE \`calendar_fire\` SET \`outcome\` = 'failed' WHERE \`status\` = 'error';`)
    })
  },
} satisfies DatabaseMigration.Migration
