import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"

export const AgentCoordinationTable = sqliteTable("agent_coordination", {
  agent: text().primaryKey(),
  task_title: text().notNull().default(""),
  task: text().notNull(),
  ...Timestamps,
})
