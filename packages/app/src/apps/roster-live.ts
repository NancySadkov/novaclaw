
import { tokenTotals, type TokenTotals } from "@/pages/home-session-meta"

export interface SessionLike {
  readonly id: string
  readonly parentID?: string | undefined
  readonly agent?: string | undefined
  readonly type?: "interactive" | "sub-agent" | "goal-oriented" | undefined
  readonly title?: string | undefined
  readonly location?: { readonly directory: string } | undefined
  readonly tokens?:
    | { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
    | undefined
  readonly time: {
    readonly created: number
    readonly updated?: number | undefined
    readonly archived?: number | undefined
  }
}

export interface RosterLive {
  readonly sessionID: string | undefined
  readonly title: string | undefined
  readonly tokens: TokenTotals
  readonly updatedAt: number | undefined
}

const isRoot = (session: SessionLike) => session.parentID === undefined || session.parentID === ""
const touchedAt = (session: SessionLike) => session.time.updated ?? session.time.created

export const chatFor = (sessions: readonly SessionLike[], agentID: string): SessionLike | undefined => {
  let best: SessionLike | undefined
  for (const session of sessions) {
    if (session.agent !== agentID || !isRoot(session)) continue
    if (session.time.archived !== undefined) continue
    if (best === undefined || touchedAt(session) > touchedAt(best)) best = session
  }
  return best
}

export const chatToClear = (
  sessions: readonly SessionLike[],
  agentID: string,
  routePath: string,
): SessionLike | undefined => {
  let routed: SessionLike | undefined
  let archived: SessionLike | undefined
  for (const session of sessions) {
    if (session.agent !== agentID || !isRoot(session)) continue
    if (routePath.split(/[/?&=]/).includes(session.id)) routed = session
    if (session.time.archived === undefined) continue
    if (archived === undefined || touchedAt(session) > touchedAt(archived)) archived = session
  }
  return routed ?? chatFor(sessions, agentID) ?? archived
}

export const rootsToClear = (
  sessions: readonly SessionLike[],
  agentID: string,
  routePath: string,
): readonly SessionLike[] => {
  const intended = chatToClear(sessions, agentID, routePath)
  if (intended === undefined) return []
  const extras = sessions.filter(
    (session) =>
      session.agent === agentID && isRoot(session) && session.time.archived === undefined && session.id !== intended.id,
  )
  return [intended, ...extras]
}

export const threadOf = (sessions: readonly SessionLike[], rootID: string): readonly SessionLike[] => {
  const byParent = new Map<string, SessionLike[]>()
  const byID = new Map<string, SessionLike>()
  for (const session of sessions) {
    byID.set(session.id, session)
    const parent = session.parentID
    if (parent === undefined || parent === "") continue
    const list = byParent.get(parent) ?? []
    list.push(session)
    byParent.set(parent, list)
  }
  const root = byID.get(rootID)
  if (root === undefined) return []
  const out: SessionLike[] = [root]
  const seen = new Set([rootID])
  for (let index = 0; index < out.length; index++) {
    for (const child of byParent.get(out[index]!.id) ?? []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      out.push(child)
    }
  }
  return out
}

export const threadRate = (
  sessions: readonly SessionLike[],
  rootID: string,
  rateOf: (sessionID: string) => number | undefined,
): number | undefined => {
  let total = 0
  for (const session of threadOf(sessions, rootID)) total += rateOf(session.id) ?? 0
  return total > 0 ? total : undefined
}

export const liveFor = (sessions: readonly SessionLike[], agentID: string): RosterLive => {
  const chat = chatFor(sessions, agentID)
  if (chat === undefined)
    return { sessionID: undefined, title: undefined, tokens: tokenTotals([]), updatedAt: undefined }
  const thread = threadOf(sessions, chat.id)
  return {
    sessionID: chat.id,
    title: chat.title?.trim() || undefined,
    tokens: tokenTotals(thread),
    updatedAt: touchedAt(chat),
  }
}

export interface UsageMinute {
  readonly minute: number
  readonly generated: number
}

export const ratePerMinute = (
  series: readonly UsageMinute[],
  input: { readonly now: number; readonly window: number },
): number | undefined => {
  if (input.window <= 0) return undefined
  const nowMinute = Math.floor(input.now / 60_000)
  const oldest = nowMinute - input.window + 1
  let total = 0
  for (const entry of series) if (entry.minute >= oldest && entry.minute <= nowMinute) total += entry.generated
  if (total <= 0) return undefined
  return total / input.window
}

export const formatRate = (perMinute: number): string => {
  if (perMinute >= 10) return String(Math.round(perMinute))
  if (perMinute >= 1) return perMinute.toFixed(1).replace(/\.0$/, "")
  return "<1"
}

export const rosterTask = (input: {
  readonly currentTask: { readonly title: string; readonly task: string } | undefined
}): { readonly title: string; readonly body: string } | undefined => {
  const title = input.currentTask?.title?.trim()
  if (!title) return undefined
  return { title, body: input.currentTask?.task?.trim() ?? "" }
}

export type ExecutionState = "starting" | "busy" | "recovering" | "paused" | "failed" | "interrupted" | "settled"

export type TerminalAttention = "complete" | "recovery"

export const isRecoveryExecutionState = (state: ExecutionState | undefined): boolean =>
  state === "paused" || state === "failed" || state === "interrupted"

export const terminalAttention = (input: {
  readonly lifecycle: string | undefined
  readonly execution: ExecutionState | undefined
  readonly failureClass?: string | undefined
}): TerminalAttention | undefined => {
  if (input.lifecycle === "exited") return "complete"
  if (input.lifecycle !== "idle") return undefined
  if (input.execution === "interrupted" && input.failureClass === "interrupt") return undefined
  if (isRecoveryExecutionState(input.execution)) return "recovery"
  return undefined
}

export type RosterState = "idle" | "working" | "waiting" | "error" | "paused"

export const rosterState = (input: {
  readonly status: { readonly type: string } | undefined
  readonly working: boolean
  readonly execution?: { readonly state: ExecutionState } | undefined
}): RosterState => {
  const execution = input.execution?.state
  if (execution === "settled") return "idle"
  if (isRecoveryExecutionState(execution)) return "paused"
  if (execution === "recovering") return "error"
  if (input.status?.type === "waiting") return "waiting"
  if (execution === "starting" || execution === "busy") return "working"
  if (input.status?.type === "retry") return "error"
  if (input.working) return "working"
  return "idle"
}
