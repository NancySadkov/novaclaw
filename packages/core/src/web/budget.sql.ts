import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core"

export const WebHostBudgetTable = sqliteTable("web_host_budget", {
  host: text().primaryKey(),
  day: text().notNull(),
  count: integer().notNull().default(0),
  tokens: real().notNull().default(0),
  updated_at: integer().notNull(),
})
