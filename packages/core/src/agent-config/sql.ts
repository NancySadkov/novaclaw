import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"
import type { ConfigAgent } from "../config/agent"

export const AgentConfigTable = sqliteTable("agent_config", {
  name: text().primaryKey(),
  layers: text({ mode: "json" }).$type<ConfigAgent.Info[]>().notNull(),
  ...Timestamps,
})

export const AgentSettingTable = sqliteTable("agent_setting", {
  key: text().primaryKey(),
  value: text({ mode: "json" }).$type<string>().notNull(),
  ...Timestamps,
})
