import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const NudgeDeliveryTable = sqliteTable(
  "session_nudge_delivery",
  {
    session_id: text().notNull(),
    nudge_id: text().notNull(),
    occurrence: text().notNull(),
    fired_at: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.session_id, table.nudge_id] })],
)
