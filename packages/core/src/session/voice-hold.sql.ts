import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const SessionVoiceHoldTable = sqliteTable("session_voice_hold", {
  session_id: text().primaryKey(),
  until: integer().notNull(),
})
