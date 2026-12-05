import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261202150000_visceral_one_syntax",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        UPDATE agent_config
        SET layers = (
          SELECT json_group_array(json(json_remove(value, '$.visceralSyntax', '$.visceralMark'))) FROM json_each(agent_config.layers)
        )
        WHERE layers LIKE '%"visceralSyntax"%' OR layers LIKE '%"visceralMark"%';
      `)
    })
  },
} satisfies DatabaseMigration.Migration
