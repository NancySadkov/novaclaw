export * as AgentRetire from "./retire"

import { DateTime, Effect } from "effect"
import { Log } from "@novaclaw/schema/log"
import type { Database } from "../database/database"
import type { EventV2 } from "../event"
import { RosterChat } from "../session/roster-chat"
import { SessionPatch } from "../session/patch"
import { SessionSchema } from "../session/schema"
import { AgentUsage } from "./usage"
import { AgentStuckCounterTable } from "../agent-stuck.sql"
import { AgentCoordinationTable } from "../coordination/sql"
import { GraphRegistry } from "./graph-registry"
import { AgentRetirement } from "./retirement"
import { eq } from "drizzle-orm"
import { ProjectNoticeTable, ProjectOfficerTable } from "../work-project/sql"


const archiveChats = (input: {
  readonly db: Database.Interface["db"]
  readonly events: EventV2.Interface
  readonly agent: string
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    const at = DateTime.makeUnsafe(Date.now())
    for (const chat of yield* RosterChat.liveChatsFor(input.db, input.agent))
      yield* SessionPatch.patchSessionRecord(
        { db: input.db, events: input.events },
        SessionSchema.ID.make(chat.id),
        (info) => ({ ...info, time: { ...info.time, archived: at } }),
      )
  })


export const CLEANERS = [
  "workers",
  "schedules",
  "default-agent",
  "workspace",
  "avatar",
  "diary",
  "messengers",
] as const

export type CleanerName = (typeof CLEANERS)[number]

type Cleaner = { readonly name: CleanerName; readonly clear: (agentID: string) => Effect.Effect<void> }

const cleaners = GraphRegistry.make<Cleaner>()

export const registerCleaner = (name: CleanerName, clear: (agentID: string) => Effect.Effect<void>) =>
  cleaners.register({ name, clear })

export const registered = (graph?: GraphRegistry.Graph): ReadonlyArray<CleanerName> =>
  cleaners.entries(graph).map((entry) => entry.name)

export const everything = (input: {
  readonly db: Database.Interface["db"]
  readonly events: EventV2.Interface
  readonly agent: string
  readonly at: number
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* AgentUsage.forget(input.db, input.agent)
    yield* input.db
      .delete(AgentStuckCounterTable)
      .where(eq(AgentStuckCounterTable.agent, input.agent))
      .run()
      .pipe(Effect.orDie)
    yield* input.db
      .delete(AgentCoordinationTable)
      .where(eq(AgentCoordinationTable.agent, input.agent))
      .run()
      .pipe(Effect.orDie)
    yield* input.db.delete(ProjectOfficerTable).where(eq(ProjectOfficerTable.agent, input.agent)).run().pipe(Effect.orDie)
    yield* input.db.delete(ProjectNoticeTable).where(eq(ProjectNoticeTable.agent, input.agent)).run().pipe(Effect.orDie)
    yield* archiveChats({ db: input.db, events: input.events, agent: input.agent })
    const wired = new Set(registered(input.db))
    for (const entry of cleaners.entries(input.db)) {
      if (entry.name === "workers") yield* entry.clear(input.agent)
      else
        yield* entry.clear(input.agent).pipe(
          Effect.catchCause((cause) =>
            Log.event("agent.retire.cleaner.failed", {
              "agent.id": input.agent,
              "agent.cleaner": entry.name,
              "agent.fault": Log.fault(cause),
            }),
          ),
        )
    }
    for (const name of CLEANERS)
      if (!wired.has(name))
        yield* Log.event("agent.retire.cleaner.missing", { "agent.id": input.agent, "agent.cleaner": name })
    yield* AgentRetirement.record(input.db, input.agent, Date.now())
  })
