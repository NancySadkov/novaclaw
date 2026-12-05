import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261202120000_train_drop_verify",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(
        `UPDATE \`train_pipeline\` SET \`definition\` = json_remove(\`definition\`, '$.steps.verify', '$.stepMinutes.verify') WHERE json_valid(\`definition\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
