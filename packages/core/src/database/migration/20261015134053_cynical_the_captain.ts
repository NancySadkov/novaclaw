import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261015134053_cynical_the_captain",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`session\` DROP COLUMN \`memory\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
