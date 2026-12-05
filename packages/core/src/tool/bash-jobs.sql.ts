import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core"

export const BashJobTable = sqliteTable(
  "bash_job",
  {
    id: text().primaryKey(),
    owner: text().notNull(),
    command: text().notNull(),
    status: text().$type<"running" | "done" | "interrupted">().notNull(),
    exit: integer(),
    survivors: text({ mode: "json" }).$type<number[]>(),
    output: text().notNull().default(""),
    truncated: integer({ mode: "boolean" }).notNull().default(false),
    time_started: integer().notNull(),
    time_done: integer(),
    pid: integer(),
    notify: integer({ mode: "boolean" }).notNull().default(false),
    notified: integer({ mode: "boolean" }).notNull().default(false),
  },
  (table) => [
    index("bash_job_owner_idx").on(table.owner),
    index("bash_job_status_idx").on(table.status),
    index("bash_job_time_started_idx").on(table.time_started),
  ],
)
