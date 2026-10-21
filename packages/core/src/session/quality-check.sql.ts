import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const SessionQualityCheckTable = sqliteTable(
  "session_quality_check",
  {
    id: text().primaryKey(),
    session_id: text().notNull(),
    label: text().notNull(),
    command: text().notNull(),
    outcome: text().notNull(),
    exit_code: integer(),
    timed_out: integer({ mode: "boolean" }).notNull().default(false),
    duration_ms: integer(),
    time_created: integer().notNull(),
  },
  (table) => [index("session_quality_check_session_idx").on(table.session_id, table.time_created)],
)
