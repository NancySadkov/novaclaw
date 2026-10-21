import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261015132459_illegal_bishop",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`DROP INDEX IF EXISTS \`memory_access_memory_idx\`;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`memory_access_recall_idx\`;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`memory_access_at_idx\`;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`memory_usage_scope_idx\`;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`memory_usage_conflict_idx\`;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`memory_usage_last_idx\`;`)
      yield* tx.run(`DROP TABLE \`memory_access\`;`)
      yield* tx.run(`DROP TABLE \`memory_usage\`;`)
      yield* tx.run(`DROP TABLE \`session_memory_cleanup\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
