import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { EventTable } from "../event/sql"
import type { SessionSchema } from "./schema"
import { SessionTable } from "./sql"

type Db = Database.Interface["db"]

const SESSION_REFERENCE_TABLES = sql`SELECT DISTINCT m."name" AS "name" FROM "sqlite_master" m, pragma_table_info(m."name") c WHERE m."type" = 'table' AND c."name" = 'session_id' ORDER BY m."name"`

const rekeyEventData = (type: string, value: unknown, oldID: string, newID: string): unknown => {
  if (value === null || typeof value !== "object") return value
  const result = { ...(value as Record<string, unknown>) }
  if (result.sessionID === oldID) result.sessionID = newID
  if (result.parentID === oldID) result.parentID = newID
  if (/^session\.(created|updated|deleted)\.\d+$/.test(type) && result.info && typeof result.info === "object") {
    const info = { ...(result.info as Record<string, unknown>) }
    if (info.id === oldID) info.id = newID
    if (info.parentID === oldID) info.parentID = newID
    result.info = info
  }
  return result
}

export const moveArchivedToHistory = (
  db: Db,
  oldID: SessionSchema.ID,
  historyID: SessionSchema.ID,
): Effect.Effect<boolean> =>
  db
    .transaction((tx) =>
      Effect.gen(function* () {
        const old = yield* tx
          .select()
          .from(SessionTable)
          .where(sql`${SessionTable.id} = ${oldID}`)
          .get()
          .pipe(Effect.orDie)
        if (!old || old.time_archived === null) return false

        yield* tx.run(sql`PRAGMA defer_foreign_keys = ON`).pipe(Effect.orDie)
        yield* tx
          .update(SessionTable)
          .set({ id: historyID })
          .where(sql`${SessionTable.id} = ${oldID}`)
          .run()
          .pipe(Effect.orDie)

        const referenceTables = yield* tx.all<{ name: string }>(SESSION_REFERENCE_TABLES).pipe(Effect.orDie)
        for (const { name: table } of referenceTables)
          yield* tx
            .run(sql`UPDATE ${sql.identifier(table)} SET "session_id" = ${historyID} WHERE "session_id" = ${oldID}`)
            .pipe(Effect.orDie)

        yield* tx
          .run(sql`UPDATE "session" SET "parent_id" = ${historyID} WHERE "parent_id" = ${oldID}`)
          .pipe(Effect.orDie)

        const sequence = yield* tx
          .get<{
            seq: number
            owner_id: string | null
          }>(sql`SELECT "seq", "owner_id" FROM "event_sequence" WHERE "aggregate_id" = ${oldID}`)
          .pipe(Effect.orDie)
        if (sequence) {
          yield* tx
            .run(
              sql`INSERT INTO "event_sequence" ("aggregate_id", "seq", "owner_id") VALUES (${historyID}, ${sequence.seq}, ${sequence.owner_id})`,
            )
            .pipe(Effect.orDie)
          const events = yield* tx
            .select()
            .from(EventTable)
            .where(sql`${EventTable.aggregate_id} = ${oldID}`)
            .all()
            .pipe(Effect.orDie)
          for (const event of events) {
            yield* tx
              .update(EventTable)
              .set({
                aggregate_id: historyID,
                data: rekeyEventData(event.type, event.data, String(oldID), String(historyID)) as Record<
                  string,
                  unknown
                >,
              })
              .where(sql`${EventTable.id} = ${event.id}`)
              .run()
              .pipe(Effect.orDie)
          }
          yield* tx.run(sql`DELETE FROM "event_sequence" WHERE "aggregate_id" = ${oldID}`).pipe(Effect.orDie)
        }

        return true
      }),
    )
    .pipe(Effect.orDie)
