import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const InstanceOperatorTable = sqliteTable("instance_operator", {
  id: integer().primaryKey(),
  birthdate: text(),
  about: text(),
  shared: integer({ mode: "boolean" }).notNull().default(true),
  secret_question: text(),
  secret_answer_hash: text(),
})
