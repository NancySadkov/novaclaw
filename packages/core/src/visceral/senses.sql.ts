import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const SessionSenseTable = sqliteTable(
  "session_sense",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    session_id: text().notNull(),
    source: text().notNull(),
    text: text().notNull(),
    at: integer().notNull(),
  },
  (table) => [index("session_sense_session_idx").on(table.session_id)],
)
