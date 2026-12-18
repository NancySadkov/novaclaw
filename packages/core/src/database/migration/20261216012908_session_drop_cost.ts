import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261216012908_session_drop_cost",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`session\` DROP COLUMN \`cost\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
