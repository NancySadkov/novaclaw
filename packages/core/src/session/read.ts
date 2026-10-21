export * as SessionRead from "./read"


import { and, asc, desc, eq, gt, isNull, like, lt, or, type SQL } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import type { SessionV2 } from "../session"
import { fromRow, metadataColumns } from "./info"
import { SessionSchema } from "./schema"
import { SessionTable } from "./sql"
import { SessionLocationRecovery } from "./location-recovery"

type Db = Database.Interface["db"]

export const list = (db: Db, input: SessionV2.ListInput = {}): Effect.Effect<SessionSchema.Info[]> =>
  Effect.gen(function* () {
    const direction = input.anchor?.direction ?? "next"
    const requestedOrder = input.order ?? "desc"
    const order = direction === "previous" ? (requestedOrder === "asc" ? "desc" : "asc") : requestedOrder
    const sortColumn = SessionTable.time_created
    const conditions: SQL[] = []
    if ("directory" in input) conditions.push(SessionLocationRecovery.matchesDirectory(input.directory))
    if (input.workspaceID) conditions.push(eq(SessionTable.workspace_id, input.workspaceID))
    if ("under" in input) {
      const top = "\uffff"
      conditions.push(
        or(
          eq(SessionTable.directory, input.under),
          and(gt(SessionTable.directory, input.under + "\\"), lt(SessionTable.directory, input.under + "\\" + top)),
          and(gt(SessionTable.directory, input.under + "/"), lt(SessionTable.directory, input.under + "/" + top)),
        )!,
      )
    }
    if (input.search) conditions.push(like(SessionTable.title, `%${input.search}%`))
    if (input.roots) conditions.push(isNull(SessionTable.parent_id))
    if (input.anchor) {
      conditions.push(
        order === "asc"
          ? or(
              gt(sortColumn, input.anchor.time),
              and(eq(sortColumn, input.anchor.time), gt(SessionTable.id, input.anchor.id)),
            )!
          : or(
              lt(sortColumn, input.anchor.time),
              and(eq(sortColumn, input.anchor.time), lt(SessionTable.id, input.anchor.id)),
            )!,
      )
    }
    const query = db
      .select(metadataColumns)
      .from(SessionTable)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(
        order === "asc" ? asc(sortColumn) : desc(sortColumn),
        order === "asc" ? asc(SessionTable.id) : desc(SessionTable.id),
      )
    const rows = yield* (input.limit === undefined ? query.all() : query.limit(input.limit).all()).pipe(Effect.orDie)
    return (direction === "previous" ? rows.toReversed() : rows).map((row) => fromRow(row))
  })

export const get = (db: Db, sessionID: SessionSchema.ID): Effect.Effect<SessionSchema.Info | undefined> =>
  db
    .select(metadataColumns)
    .from(SessionTable)
    .where(eq(SessionTable.id, sessionID))
    .get()
    .pipe(
      Effect.orDie,
      Effect.map((row) => (row ? fromRow(row) : undefined)),
    )

export const diff = (db: Db, sessionID: SessionSchema.ID) =>
  db
    .select({ diffs: SessionTable.summary_diffs })
    .from(SessionTable)
    .where(eq(SessionTable.id, sessionID))
    .get()
    .pipe(
      Effect.orDie,
      Effect.map((row) => (row ? (row.diffs ?? []) : undefined)),
    )
