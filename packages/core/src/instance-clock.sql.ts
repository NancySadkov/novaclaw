import { integer, sqliteTable } from "drizzle-orm/sqlite-core"

export const InstanceClockTable = sqliteTable("instance_clock", {
  id: integer().primaryKey(),
  offset_ms: integer().notNull(),
})
