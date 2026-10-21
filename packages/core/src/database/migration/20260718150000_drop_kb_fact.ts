import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260718150000_drop_kb_fact",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`DROP TABLE IF EXISTS \`kb_fact\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
