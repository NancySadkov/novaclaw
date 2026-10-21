import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261011011232_agent_coordination_title",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`agent_coordination\` ADD \`task_title\` text DEFAULT '' NOT NULL;`)
    })
  },
} satisfies DatabaseMigration.Migration
