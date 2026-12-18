import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261213020702_diary_retire_rewrite",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`agent_diary\` DROP COLUMN \`rewrite\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
