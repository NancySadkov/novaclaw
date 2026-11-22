import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const DeviceConsentTable = sqliteTable("device_consent", {
  key: text().primaryKey(),
  label: text().notNull(),
  platform: text().notNull(),
  disabled: text({ mode: "json" }).$type<string[]>().notNull(),
  disclosed_at: integer(),
  time_seen: integer().notNull(),
  time_updated: integer().notNull(),
})
