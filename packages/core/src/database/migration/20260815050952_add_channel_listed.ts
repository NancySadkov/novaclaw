import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260815050952_add_channel_listed",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`community_channel\` ADD \`listed\` integer DEFAULT false NOT NULL;`)
      yield* tx.run(`UPDATE \`community_channel\` SET \`listed\` = true WHERE lower(ltrim(name, '#')) = 'novaclaw';`)
    })
  },
} satisfies DatabaseMigration.Migration
