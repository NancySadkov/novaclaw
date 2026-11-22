import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261022194213_permissions_become_folder_access",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`DROP TABLE \`session_auto_grant\`;`)
      yield* tx.run(`ALTER TABLE \`session\` DROP COLUMN \`permission_mode\`;`)
      yield* tx.run(`ALTER TABLE \`session\` DROP COLUMN \`ask_before_changes\`;`)
      yield* tx.run(`DELETE FROM \`runtime_setting\` WHERE \`key\` = 'permissions';`)
      yield* tx.run(
        `UPDATE \`agent_config\` SET \`layers\` = (SELECT json_group_array(json(json_remove(\`value\`, '$.permissions', '$.permissionMode'))) FROM json_each(\`agent_config\`.\`layers\`)) WHERE \`layers\` LIKE '%"permission%';`,
      )
      yield* tx.run(`UPDATE \`session_policy_decision\` SET \`decision\` = 'full-access' WHERE \`decision\` = 'approve';`)
    })
  },
} satisfies DatabaseMigration.Migration
