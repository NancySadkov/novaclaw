import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"
import type { ConfigReference } from "../config/reference"

export const ReferenceConfigTable = sqliteTable("reference_config", {
  name: text().primaryKey(),
  layers: text({ mode: "json" }).$type<ConfigReference.Entry[]>().notNull(),
  ...Timestamps,
})
