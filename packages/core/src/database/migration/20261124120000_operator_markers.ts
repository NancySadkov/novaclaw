import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

const REWRITES: readonly (readonly [string, string])[] = [
  ["not a message from your user.] ", "not a message from your operator.] "],
  ["[Your user reacted]", "[Your operator reacted]"],
  ["Your user liked your message: “", "Your operator liked your message: “"],
  ["shown and spoken to your user.", "shown and spoken to your operator."],
]

const COLUMNS: readonly (readonly [string, string])[] = [
  ["event", "data"],
  ["session_input", "prompt"],
  ["session_message", "data"],
]

const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`

export default {
  id: "20261124120000_operator_markers",
  up(tx) {
    return Effect.gen(function* () {
      for (const [table, column] of COLUMNS)
        for (const [before, after] of REWRITES)
          yield* tx.run(
            `UPDATE \`${table}\` SET \`${column}\` = replace(\`${column}\`, ${quoted(before)}, ${quoted(after)}) ` +
              `WHERE instr(\`${column}\`, ${quoted(before)}) > 0;`,
          )
    })
  },
} satisfies DatabaseMigration.Migration
