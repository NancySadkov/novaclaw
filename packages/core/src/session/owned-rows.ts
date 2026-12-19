export * as SessionOwnedRows from "./owned-rows"

import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"

type Db = Database.Interface["db"]

export const OWNER_COLUMN = "session_id"

export const OUTLIVES_THE_CHAT: ReadonlySet<string> = new Set(["messenger_binding"])

export const tables = (db: Db): Effect.Effect<readonly string[]> =>
  db
    .all<{ name: string }>(
      sql`SELECT m.name AS name FROM sqlite_master m JOIN pragma_table_info(m.name) c ON c.name = ${OWNER_COLUMN}
          WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY m.name`,
    )
    .pipe(
      Effect.map((rows) => rows.map((row) => row.name).filter((name) => !OUTLIVES_THE_CHAT.has(name))),
      Effect.orDie,
    )

export const forget = (db: Db, sessionID: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (const table of yield* tables(db))
      yield* db.run(sql`DELETE FROM ${sql.identifier(table)} WHERE ${sql.identifier(OWNER_COLUMN)} = ${sessionID}`).pipe(Effect.orDie)
  })
