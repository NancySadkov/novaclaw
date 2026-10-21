export * as RosterChat from "./roster-chat"

import { and, desc, eq, isNull } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { SessionTable } from "./sql"

type Db = Database.Interface["db"]


export interface Chat {
  readonly id: string
  readonly title: string
  readonly directory: string
}

export interface RootChat extends Chat {
  readonly archived: number | null
}

export const chatFor = (db: Db, agentID: string) =>
  db
    // ⚠️ `directory` rides along because a caller that has to tell this chat something TRUE about
    // where it runs cannot get that from anywhere else — the colleague's configured folder and the
    // chat's actual root diverge the moment it is reassigned (`agent/workspace.ts`).
    .select({ id: SessionTable.id, title: SessionTable.title, directory: SessionTable.directory })
    .from(SessionTable)
    .where(
      and(
        eq(SessionTable.agent, agentID),
        isNull(SessionTable.parent_id),
        isNull(SessionTable.time_archived),
      ),
    )
    .orderBy(desc(SessionTable.time_updated))
    .limit(1)
    .all()
    .pipe(
      Effect.map((rows): Chat | undefined => rows[0]),
      Effect.orDie,
    )

export const liveChatsFor = (db: Db, agentID: string) =>
  db
    .select({ id: SessionTable.id, title: SessionTable.title, directory: SessionTable.directory })
    .from(SessionTable)
    .where(
      and(eq(SessionTable.agent, agentID), isNull(SessionTable.parent_id), isNull(SessionTable.time_archived)),
    )
    .orderBy(desc(SessionTable.time_updated))
    .all()
    .pipe(Effect.map((rows): ReadonlyArray<Chat> => rows), Effect.orDie)

export const allRootsFor = (db: Db, agentID: string) =>
  db
    .select({
      id: SessionTable.id,
      title: SessionTable.title,
      directory: SessionTable.directory,
      archived: SessionTable.time_archived,
    })
    .from(SessionTable)
    .where(and(eq(SessionTable.agent, agentID), isNull(SessionTable.parent_id)))
    .orderBy(desc(SessionTable.time_updated))
    .all()
    .pipe(Effect.map((rows): ReadonlyArray<RootChat> => rows), Effect.orDie)
