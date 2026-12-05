import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const SessionRestraintTable = sqliteTable("session_restraint", {
  session_id: text().primaryKey(),
  held: integer({ mode: "boolean" }).notNull().default(false),
  muted: integer({ mode: "boolean" }).notNull().default(false),
  updated_at: integer().notNull(),
})
