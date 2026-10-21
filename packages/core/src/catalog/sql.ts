import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"
import type { ProviderV2 } from "../provider"
import type { ConfigProvider } from "../config/provider"

export const CatalogProviderTable = sqliteTable("catalog_provider", {
  id: text().$type<ProviderV2.ID>().primaryKey(),
  layers: text({ mode: "json" }).$type<ConfigProvider.Info[]>().notNull(),
  ...Timestamps,
})

export const CatalogSettingTable = sqliteTable("catalog_setting", {
  key: text().primaryKey(),
  value: text({ mode: "json" }).$type<string>().notNull(),
  ...Timestamps,
})
