import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"
import type { ConfigCommand } from "../config/command"

export const CommandConfigTable = sqliteTable("command_config", {
  name: text().primaryKey(),
  layers: text({ mode: "json" }).$type<ConfigCommand.Info[]>().notNull(),
  ...Timestamps,
})
