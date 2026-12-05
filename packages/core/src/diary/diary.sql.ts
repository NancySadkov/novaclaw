import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const AgentDiaryTable = sqliteTable(
  "agent_diary",
  {
    agent: text().notNull(),
    day: text().notNull(),
    text: text().notNull(),
    created: integer().notNull(),
    updated: integer().notNull(),
    rewrite: integer({ mode: "boolean" }).notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.agent, table.day] })],
)

export const AgentDiaryEarlierTable = sqliteTable(
  "agent_diary_earlier",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    agent: text().notNull(),
    day: text().notNull(),
    text: text().notNull(),
    kind: text().notNull(),
    replaced: integer().notNull(),
  },
  (table) => [index("agent_diary_earlier_agent_day_idx").on(table.agent, table.day)],
)
