import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const AgentTokenMinuteTable = sqliteTable(
  "agent_token_minute",
  {
    agent: text().notNull(),
    minute: integer().notNull(),
    generated: integer().notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.agent, table.minute] })],
)
