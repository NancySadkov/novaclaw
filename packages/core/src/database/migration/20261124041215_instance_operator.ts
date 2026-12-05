import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261124041215_instance_operator",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`instance_operator\` (
          \`id\` integer PRIMARY KEY,
          \`birthdate\` text,
          \`about\` text,
          \`shared\` integer DEFAULT true NOT NULL,
          \`secret_question\` text,
          \`secret_answer_hash\` text
        );
      `)
      yield* tx.run(`
        INSERT INTO \`instance_operator\` (\`id\`, \`about\`, \`shared\`)
        SELECT 1, nullif(trim(json_extract(\`value\`, '$.about')), ''),
          CASE WHEN json_extract(\`value\`, '$.enabled') = 0 THEN 0 ELSE 1 END
        FROM \`runtime_setting\` WHERE \`key\` = 'user_profile';
      `)
      yield* tx.run(`DELETE FROM \`runtime_setting\` WHERE \`key\` IN ('user_profile', 'username');`)
    })
  },
} satisfies DatabaseMigration.Migration
