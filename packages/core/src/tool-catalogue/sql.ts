import { index, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"

export const ToolCatalogueTable = sqliteTable(
  "tool_catalogue",
  {
    scope: text().notNull(),
    name: text().notNull(),
    server: text().notNull(),
    description: text().notNull(),
    argument_names: text().notNull(),
    arguments: text({ mode: "json" })
      .$type<ReadonlyArray<{ readonly name: string; readonly description?: string }>>()
      .notNull(),
    input_schema: text({ mode: "json" }).$type<unknown>().notNull(),
    keywords: text().notNull().default(""),
    ...Timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.name] }),
    index("tool_catalogue_scope_server_idx").on(table.scope, table.server),
  ],
)
