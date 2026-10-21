import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260928093000_colleague_is_always_reachable",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        UPDATE agent_config
        SET layers = (
          SELECT json_group_array(
            CASE
              WHEN json_type(layer.value, '$.permissions') = 'array'
                THEN json_set(layer.value, '$.permissions', (
                  SELECT json_group_array(rule.value)
                  FROM json_each(layer.value, '$.permissions') AS rule
                  WHERE json_extract(rule.value, '$.action') <> 'colleague'
                ))
              ELSE layer.value
            END
          )
          FROM json_each(agent_config.layers) AS layer
        )
        WHERE EXISTS (
          SELECT 1
          FROM json_each(agent_config.layers) AS candidate
          WHERE EXISTS (
            SELECT 1
            FROM json_each(candidate.value, '$.permissions') AS rule
            WHERE json_extract(rule.value, '$.action') = 'colleague'
          )
        );
      `)
    })
  },
} satisfies DatabaseMigration.Migration
