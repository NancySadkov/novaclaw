import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"

export const RuntimeSettingTable = sqliteTable("runtime_setting", {
  key: text().primaryKey(),
  value: text({ mode: "json" }).notNull(),
  ...Timestamps,
})
