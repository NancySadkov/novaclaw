import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core"
import { WorkspaceV2 } from "../workspace"

export const WorkspaceTable = sqliteTable("workspace", {
  id: text().$type<WorkspaceV2.ID>().primaryKey(),
  type: text().notNull(),
  name: text().notNull().default(""),
  branch: text(),
  directory: text(),
  extra: text({ mode: "json" }),
  origin: text().notNull(),
  time_used: integer()
    .notNull()
    .$default(() => Date.now()),
})
