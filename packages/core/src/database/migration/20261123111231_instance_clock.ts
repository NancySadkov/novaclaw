import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261123111231_instance_clock",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`instance_clock\` (
          \`id\` integer PRIMARY KEY,
          \`offset_ms\` integer NOT NULL
        );
      `)
    })
  },
} satisfies DatabaseMigration.Migration
