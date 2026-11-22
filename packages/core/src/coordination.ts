export * as Coordination from "./coordination"

import { eq, inArray } from "drizzle-orm"
import { Effect } from "effect"
import { AgentV2 } from "./agent"
import { AgentTeamChat } from "./agent/team-chat"
import { AgentCoordinationTable } from "./coordination/sql"
import {
  TASK_MAX,
  TITLE_MAX,
  TITLE_WORDS_MAX,
  TITLE_WORDS_MIN,
  badTitleNotice,
  detailOf,
  formatDetail,
  snapshotOf,
  taskOrNone,
  taskTooLongNotice,
  tasksOf,
  titleOrDerived,
  titleTooLongNotice,
  titleWordCount,
} from "./coordination/task"
import type { Detail } from "./coordination/task"
import type { Database } from "./database/database"

export {
  TASK_MAX,
  TITLE_MAX,
  TITLE_WORDS_MAX,
  TITLE_WORDS_MIN,
  badTitleNotice,
  taskOrNone,
  taskTooLongNotice,
  snapshotOf,
  tasksOf,
  formatDetail,
  detailOf,
  titleOrDerived,
  titleTooLongNotice,
  titleWordCount,
}
export type { Detail }


export interface Entry {
  readonly agent: AgentV2.ID
  readonly name?: string | undefined
  readonly title?: string | undefined
  readonly superior?: AgentV2.ID | undefined
  readonly taskTitle?: string | undefined
  readonly task?: string | undefined
  readonly teamCoordination: boolean
}

export const get = (db: Database.Interface["db"], agent: string): Effect.Effect<Detail | undefined> =>
  db
    .select({ title: AgentCoordinationTable.task_title, task: AgentCoordinationTable.task })
    .from(AgentCoordinationTable)
    .where(eq(AgentCoordinationTable.agent, agent))
    .get()
    .pipe(
      Effect.map((found) => (found === undefined ? undefined : detailOf(found.title, found.task))),
      Effect.orDie,
    )

export const taskMap = (
  db: Database.Interface["db"],
  agents: readonly string[],
): Effect.Effect<ReadonlyMap<string, Detail>> =>
  agents.length === 0
    ? Effect.succeed(new Map<string, Detail>())
    : db
        .select()
        .from(AgentCoordinationTable)
        .where(inArray(AgentCoordinationTable.agent, [...agents]))
        .all()
        .pipe(
          Effect.map((rows) => new Map(rows.map((r) => [r.agent, detailOf(r.task_title, r.task)] as const))),
          Effect.orDie,
        )

export const put = (db: Database.Interface["db"], agent: string, detail: Detail): Effect.Effect<void> => {
  const now = Date.now()
  const title = detail.title.trim()
  const task = detail.task.trim()
  return db
    .insert(AgentCoordinationTable)
    .values({ agent, task_title: title, task, time_created: now, time_updated: now })
    .onConflictDoUpdate({ target: AgentCoordinationTable.agent, set: { task_title: title, task, time_updated: now } })
    .run()
    .pipe(Effect.orDie, Effect.asVoid)
}

export const remove = (db: Database.Interface["db"], agent: string): Effect.Effect<void> =>
  db
    .delete(AgentCoordinationTable)
    .where(eq(AgentCoordinationTable.agent, agent))
    .run()
    .pipe(Effect.orDie, Effect.asVoid)

const entry = (agent: AgentV2.Info, tasks: ReadonlyMap<string, Detail>): Entry => {
  const detail = tasks.get(String(agent.id))
  const taskTitle = detail === undefined ? undefined : titleOrDerived(detail)
  return {
    agent: agent.id,
    ...(agent.name === undefined ? {} : { name: agent.name }),
    ...(agent.title === undefined ? {} : { title: agent.title }),
    ...(agent.superior === undefined ? {} : { superior: agent.superior }),
    ...(detail === undefined
      ? {}
      : {
          ...(taskTitle === undefined ? {} : { taskTitle }),
          task: detail.task,
        }),
    teamCoordination: agent.teamCoordination !== false,
  }
}

export const supervisorBoard = (
  roster: readonly AgentV2.Info[],
  tasks: ReadonlyMap<string, Detail>,
  supervisorID: string,
): readonly Entry[] => {
  const anchor = roster.find((agent) => String(agent.id) === supervisorID)
  if (anchor === undefined) return []
  return [anchor, ...AgentV2.directReports(supervisorID, roster)].map((agent) => entry(agent, tasks))
}

export const teamBoard = (
  roster: readonly AgentV2.Info[],
  tasks: ReadonlyMap<string, Detail>,
  officerID: string,
): readonly Entry[] => {
  const members = new Set(AgentTeamChat.memberIDs(roster, officerID))
  return roster.filter((agent) => members.has(String(agent.id))).map((agent) => entry(agent, tasks))
}

export const format = (entries: readonly Entry[], selfID: string): string => {
  if (entries.length === 0) return "No one to show — name a supervisor whose team you belong to."
  return entries
    .map((item) => {
      const name = item.name?.trim() || item.agent
      const role = item.title?.trim()
      const you = item.agent === selfID ? " (you)" : ""
      const coordination = item.teamCoordination ? "" : " · team coordination off"
      const line =
        item.task === undefined
          ? taskOrNone(undefined)
          : formatDetail({ title: item.taskTitle ?? "", task: item.task })
      return `${name}${role ? ` - ${role}` : ""}${you}: ${line}${coordination}`
    })
    .join("\n")
}
