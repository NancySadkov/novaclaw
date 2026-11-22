import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261115140000_officer_kind_replaces_short_chat",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        UPDATE agent_config
        SET layers = (
          SELECT json_group_array(json(
            CASE WHEN json_extract(value, '$.shortChat') = 1
              THEN json_set(json_remove(value, '$.shortChat'), '$.kind', 'chat')
              ELSE json_remove(value, '$.shortChat')
            END
          )) FROM json_each(agent_config.layers)
        )
        WHERE layers LIKE '%"shortChat"%'
          AND NOT EXISTS (
            SELECT 1 FROM json_each(agent_config.layers) WHERE json_extract(value, '$.kind') IS NOT NULL
          );
      `)
      yield* tx.run(`
        UPDATE agent_config
        SET layers = (
          SELECT json_group_array(json(json_remove(value, '$.shortChat'))) FROM json_each(agent_config.layers)
        )
        WHERE layers LIKE '%"shortChat"%';
      `)
    })
  },
} satisfies DatabaseMigration.Migration
