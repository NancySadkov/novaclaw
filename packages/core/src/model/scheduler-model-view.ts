export * as SchedulerModelView from "./scheduler-model-view"

import type { ConfigAgent } from "../config/agent"
import { fold } from "../agent-config-store"
import { AgentV2 } from "../agent"
import { halted } from "../session/execution-attempt"

export interface OfficerSession {
  readonly agent: string | null | undefined
  readonly result: unknown
  readonly archived: number | null
  readonly executionState: string | undefined
}

export const runningOfficers = (sessions: readonly OfficerSession[]): ReadonlySet<string> => {
  const running = new Set<string>()
  for (const session of sessions) {
    if (session.agent === null || session.agent === undefined) continue
    if (session.result !== null && session.result !== undefined) continue
    if (session.archived !== null) continue
    if (session.executionState !== undefined && halted(session.executionState)) continue
    running.add(session.agent)
  }
  return running
}

export const assignedModelRefs = (
  configured: Readonly<Record<string, readonly ConfigAgent.Info[]>>,
  running: ReadonlySet<string>,
): ReadonlySet<string> => new Set(assignedModels(configured, running).keys())

export const assignedModels = (
  configured: Readonly<Record<string, readonly ConfigAgent.Info[]>>,
  running: ReadonlySet<string>,
): ReadonlyMap<string, readonly string[]> => {
  const assigned = new Map<string, string[]>()
  const paused = AgentV2.effectivePausedFromStored(configured)
  for (const [name, layers] of Object.entries(configured)) {
    if (!running.has(name)) continue
    if (paused.has(name)) continue
    const folded = fold(layers)
    if (folded?.model === undefined) continue
    const officers = assigned.get(folded.model) ?? []
    officers.push(name)
    assigned.set(folded.model, officers)
  }
  for (const officers of assigned.values()) officers.sort()
  return assigned
}
