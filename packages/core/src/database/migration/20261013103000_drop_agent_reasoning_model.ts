import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261013103000_drop_agent_reasoning_model",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        UPDATE agent_config
        SET layers = (
          SELECT json_group_array(json_remove(value, '$.reasoningModel')) FROM json_each(agent_config.layers)
        )
        WHERE layers LIKE '%"reasoningModel"%';
      `)
    })
  },
} satisfies DatabaseMigration.Migration
