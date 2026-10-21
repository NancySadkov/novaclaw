import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const SessionPolicyDecisionTable = sqliteTable(
  "session_policy_decision",
  {
    id: text().primaryKey(),
    session_id: text().notNull(),
    tool_call_id: text().notNull(),
    tool: text().notNull(),
    decision: text().notNull(),
    detail: text().notNull(),
    providers: text({ mode: "json" })
      .$type<ReadonlyArray<{ readonly id: string; readonly outcome: string; readonly detail?: string }>>()
      .notNull(),
    patched: text({ mode: "json" }).$type<Record<string, unknown>>(),
    time_created: integer().notNull(),
  },
  (table) => [
    index("session_policy_decision_session_idx").on(table.session_id, table.time_created),
    index("session_policy_decision_call_idx").on(table.tool_call_id),
  ],
)
