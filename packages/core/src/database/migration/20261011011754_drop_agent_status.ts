import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261011011754_drop_agent_status",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`DROP TABLE \`agent_status\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
