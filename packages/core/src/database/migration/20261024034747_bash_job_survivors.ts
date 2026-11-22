import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261024034747_bash_job_survivors",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`bash_job\` ADD \`survivors\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
