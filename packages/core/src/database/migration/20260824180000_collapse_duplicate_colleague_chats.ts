import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260824180000_collapse_duplicate_colleague_chats",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(
        "UPDATE `session` SET `time_archived` = CAST(strftime('%s','now') AS INTEGER) * 1000 " +
          "WHERE `parent_id` IS NULL " +
          "  AND `time_archived` IS NULL " +
          "  AND `agent` IS NOT NULL " +
          "  AND `agent` NOT IN ('build', 'plan') " +
          "  AND EXISTS ( " +
          "    SELECT 1 FROM `session` AS `newer` " +
          "    WHERE `newer`.`agent` = `session`.`agent` " +
          "      AND `newer`.`parent_id` IS NULL " +
          "      AND `newer`.`time_archived` IS NULL " +
          "      AND ( `newer`.`time_updated` > `session`.`time_updated` " +
          "         OR (`newer`.`time_updated` = `session`.`time_updated` AND `newer`.`id` > `session`.`id`) ) " +
          "  );",
      )
    })
  },
} satisfies DatabaseMigration.Migration
