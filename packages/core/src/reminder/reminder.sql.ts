import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const AgentReminderTable = sqliteTable(
  "agent_reminder",
  {
    agent: text().notNull(),
    id: integer().notNull(),
    session_id: text().notNull(),
    kind: text().notNull(),
    description: text().notNull(),
    every_seconds: integer(),
    repeat: text(),
    anchor_day: integer(),
    due_at: integer().notNull(),
    state: text().notNull(),
    created: integer().notNull(),
    fired_at: integer(),
  },
  (table) => [
    primaryKey({ columns: [table.agent, table.id] }),
    index("agent_reminder_due_idx").on(table.state, table.due_at),
  ],
)
