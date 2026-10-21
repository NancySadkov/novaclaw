import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const SessionCompactionRequestTable = sqliteTable("session_compaction_request", {
  session_id: text().primaryKey(),
  requested_at: integer().notNull(),
  mode: text().$type<"fold" | "break">().notNull().default("fold"),
})
