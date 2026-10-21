import { Effect } from "effect"
import { Log } from "@novaclaw/schema/log"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260819032112_drop_plugin_config",
  up(tx) {
    return Effect.gen(function* () {
      const rows = yield* tx.all<{ package: string }>("SELECT `package` FROM `plugin_config`")
      for (const row of rows) yield* Log.event("plugin.config.dropped", { "plugin.package": row.package })
      yield* tx.run(`DROP TABLE \`plugin_config\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
