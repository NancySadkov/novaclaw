import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261127223059_affect",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`session_affect\` (
          \`session_id\` text PRIMARY KEY,
          \`state\` text NOT NULL,
          \`updated_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_stimulus\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`session_id\` text NOT NULL,
          \`stimulus\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`touch_kind\` (
          \`id\` text PRIMARY KEY,
          \`kind\` text NOT NULL,
          \`updated_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`CREATE INDEX \`session_stimulus_session_idx\` ON \`session_stimulus\` (\`session_id\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
