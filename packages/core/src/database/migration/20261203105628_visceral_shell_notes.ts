import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261203105628_visceral_shell_notes",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`bash_job\` ADD \`pid\` integer;`)
      yield* tx.run(`ALTER TABLE \`bash_job\` ADD \`notify\` integer DEFAULT false NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`bash_job\` ADD \`notified\` integer DEFAULT false NOT NULL;`)
    })
  },
} satisfies DatabaseMigration.Migration
