import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260720120000_drop_kb_vec_leftovers",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run("DROP TABLE IF EXISTS `kb_chunk_fts`;")
      yield* tx.run("DROP TABLE IF EXISTS `kb_chunk`;")
      yield* tx.run("DROP TABLE IF EXISTS `kb_doc`;")
    })
  },
} satisfies DatabaseMigration.Migration
