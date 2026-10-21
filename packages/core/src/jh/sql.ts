import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"


export const JhPlanTable = sqliteTable(
  "jh_plan",
  {
    id: text("id").primaryKey(),
    goal: text("goal").notNull(),
    status: text("status").notNull(), // "running" | "done" | "blocked"
    state: text("state", { mode: "json" }).$type<unknown>().notNull(), // serialized State minus artifacts/log
    timeCreated: integer("time_created").notNull(),
    timeUpdated: integer("time_updated").notNull(),
  },
  (t) => [index("jh_plan_time_updated_id_idx").on(t.timeUpdated, t.id)],
)

export const JhArtifactTable = sqliteTable(
  "jh_artifact",
  {
    planID: text("plan_id").notNull(),
    artifactID: text("artifact_id").notNull(),
    type: text("type").notNull(),
    hash: text("hash").notNull(),
    content: text("content").notNull(),
  },
  (t) => [primaryKey({ columns: [t.planID, t.artifactID] })],
)

export const JhLogTable = sqliteTable(
  "jh_log",
  {
    planID: text("plan_id").notNull(),
    seq: integer("seq").notNull(),
    entry: text("entry", { mode: "json" }).$type<unknown>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.planID, t.seq] })],
)
