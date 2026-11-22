export * as StopMark from "./stop-mark"

import { and, eq } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import type { SessionSchema } from "./schema"
import { SessionExecutionTable } from "./sql"

export const stoppedByPerson = (
  db: Database.Interface["db"],
  sessionID: SessionSchema.ID,
): Effect.Effect<boolean> =>
  db
    .select({ sessionID: SessionExecutionTable.session_id })
    .from(SessionExecutionTable)
    .where(
      and(
        eq(SessionExecutionTable.session_id, sessionID),
        eq(SessionExecutionTable.failure_class, "interrupt"),
      ),
    )
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) => rows.length > 0),
    )

export const clear = (db: Database.Interface["db"], sessionID: SessionSchema.ID): Effect.Effect<void> =>
  db
    .update(SessionExecutionTable)
    .set({ failure_class: null, failure_detail: null })
    .where(eq(SessionExecutionTable.session_id, sessionID))
    .run()
    .pipe(Effect.orDie, Effect.asVoid)
