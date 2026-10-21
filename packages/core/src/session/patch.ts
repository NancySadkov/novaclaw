export * as SessionPatch from "./patch"

import { Effect } from "effect"
import { eq } from "drizzle-orm"
import type { Database } from "../database/database"
import type { EventV2 } from "../event"
import { Location } from "../location"
import { AbsolutePath } from "../schema"
import { SessionRecordEvent } from "@novaclaw/schema/session-record-event"
import { SessionSchema } from "./schema"
import { SessionTable } from "./sql"
import { fromRow } from "./info"

export const patchSessionRecord = (
  deps: {
    readonly db: Database.Interface["db"]
    readonly events: EventV2.Interface
  },
  sessionID: SessionSchema.ID,
  merge: (info: SessionSchema.Info) => SessionSchema.Info | undefined,
  options?: { readonly clearArchived?: boolean },
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const row = yield* deps.db
      .select()
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID))
      .get()
      .pipe(Effect.orDie)
    if (!row) return false
    const current = fromRow(row)
    const next = merge(current)
    if (next) {
      const info = next.summary && next.summary === current.summary
        ? SessionSchema.Info.make({ ...next, summary: { ...next.summary, diffs: undefined } })
        : next
      yield* deps.events.publish(
        SessionRecordEvent.Updated,
        {
          sessionID,
          info,
          ...(options?.clearArchived === true ? { clearArchived: true } : {}),
        },
        {
          location: Location.Ref.make({
            directory: AbsolutePath.make(row.directory),
            workspaceID: row.workspace_id ?? undefined,
          }),
        },
      )
    }
    return true
  })
