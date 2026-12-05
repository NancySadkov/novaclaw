import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const TouchKindTable = sqliteTable("touch_kind", {
  id: text().primaryKey(),
  kind: text().notNull(),
  updated_at: integer().notNull(),
})
