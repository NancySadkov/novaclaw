import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const SessionAffectTable = sqliteTable("session_affect", {
  session_id: text().primaryKey(),
  state: text().notNull(),
  updated_at: integer().notNull(),
})

export const SessionStimulusTable = sqliteTable(
  "session_stimulus",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    session_id: text().notNull(),
    stimulus: text().notNull(),
    at: integer().notNull(),
  },
  (table) => [index("session_stimulus_session_idx").on(table.session_id)],
)
