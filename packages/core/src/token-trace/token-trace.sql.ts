import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const SessionTokenTraceTable = sqliteTable(
  "session_token_trace",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    session_id: text().notNull(),
    message_id: text().notNull(),
    channel: text().notNull(),
    scores: text({ mode: "json" }).notNull(),
    at: integer().notNull(),
  },
  (table) => [
    index("session_token_trace_session_idx").on(table.session_id),
    index("session_token_trace_message_idx").on(table.message_id),
  ],
)
