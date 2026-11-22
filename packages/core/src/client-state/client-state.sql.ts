import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const ClientStateTable = sqliteTable(
  "client_state",
  {
    scope: text().notNull(),
    key: text().notNull(),
    value: text().notNull(),
    time_updated: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.scope, table.key] })],
)
