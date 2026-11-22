
import { AgentV2 } from "@novaclaw/core/agent"

export interface AgentLike {
  readonly id: string
  readonly name?: string | undefined
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly superior?: string | undefined
  readonly personality?: string | undefined
  readonly system?: string | undefined
  readonly model?: { readonly providerID: string; readonly id: string } | undefined
  readonly paused?: boolean | undefined
  readonly config?: Record<string, unknown> | undefined
  readonly avatar?: string | undefined
  readonly workspace?: string | undefined
  readonly currentTask?: { readonly title: string; readonly task: string } | undefined
  readonly toolLabels?: boolean | undefined
  readonly mode: "primary" | "subagent" | "all"
  readonly hidden: boolean
  readonly service?: boolean | undefined
  readonly color?: string | undefined
}

export interface ContactView {
  readonly id: string
  readonly superior?: string | undefined
  readonly name: string
  readonly title: string | undefined
  readonly currentTask: { readonly title: string; readonly task: string } | undefined
  readonly avatar: string | undefined
  readonly color: string | undefined
  readonly governing: boolean
  readonly paused: boolean
  readonly pausedBySuperior: boolean
  readonly removable: boolean
}

export const GOVERNING_ID = "nova"

export const superiorCandidates = (roster: readonly AgentLike[], selfID: string): readonly AgentLike[] => {
  const byID = new Map(roster.map((agent) => [agent.id, agent]))
  const reachesSelf = (candidate: AgentLike) => {
    const seen = new Set<string>()
    let current: AgentLike | undefined = candidate
    while (current?.superior && !seen.has(current.id)) {
      if (current.superior === selfID) return true
      seen.add(current.id)
      current = byID.get(current.superior)
    }
    return false
  }
  return roster.filter(
    (candidate) =>
      candidate.id !== selfID &&
      candidate.id !== GOVERNING_ID &&
      isColleague(candidate) &&
      candidate.paused !== true &&
      !reachesSelf(candidate),
  )
}

export const displayName = (id: string): string =>
  id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ") || id

export const POSTURE_AGENTS: ReadonlySet<string> = AgentV2.POSTURE_IDS

export const isColleague = (agent: AgentLike): boolean => AgentV2.isColleague(agent)

const view = (agent: AgentLike, pausedBySuperior = false): ContactView => {
  const governing = agent.id === GOVERNING_ID
  return {
    id: agent.id,
    superior: agent.superior,
    name: agent.name?.trim() || displayName(agent.id),
    title: agent.title?.trim() || undefined,
    currentTask: agent.currentTask,
    avatar: agent.avatar?.trim() || undefined,
    color: agent.color,
    governing,
    paused: agent.paused === true,
    pausedBySuperior: agent.paused === true && pausedBySuperior,
    removable: !AgentV2.isProtected(agent.id),
  }
}

export const applyOfficerOrder = (
  officers: readonly ContactView[],
  saved: readonly string[],
): readonly ContactView[] => {
  const byID = new Map(officers.map((officer) => [officer.id, officer]))
  const ordered: ContactView[] = []
  for (const id of saved) {
    const officer = byID.get(id)
    if (!officer || officer.governing) continue
    ordered.push(officer)
    byID.delete(id)
  }
  for (const officer of officers) {
    if (officer.governing || !byID.has(officer.id)) continue
    ordered.push(officer)
  }
  return ordered
}

export const moveOfficerOrder = (officerIDs: readonly string[], fromID: string, toID: string): string[] | undefined => {
  if (fromID === toID) return
  const next = [...officerIDs]
  const from = next.indexOf(fromID)
  const to = next.indexOf(toID)
  if (from < 0 || to < 0) return
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export const roster = (agents: readonly AgentLike[], saved: readonly string[] = []): readonly ContactView[] => {
  const colleagues = agents.filter(isColleague)
  const byID = new Map(colleagues.map((agent) => [agent.id, agent]))
  const bySuperior = (agent: AgentLike): boolean => {
    if (agent.paused !== true) return false
    const superior = agent.superior ?? GOVERNING_ID
    return superior !== agent.id && byID.get(superior)?.paused === true
  }
  const natural = colleagues
    .map((agent) => view(agent, bySuperior(agent)))
    .sort((left, right) => {
      if (left.governing !== right.governing) return left.governing ? -1 : 1
      return left.name.localeCompare(right.name)
    })
  const nova = natural.find((item) => item.governing)
  const officers = applyOfficerOrder(natural, saved)
  return nova ? [nova, ...officers] : officers
}

export const searchRoster = (views: readonly ContactView[], query: string): readonly ContactView[] => {
  const needle = query.trim().toLowerCase()
  if (needle === "") return views
  return views.filter((item) =>
    [item.name, item.title ?? "", item.id].some((field) => field.toLowerCase().includes(needle)),
  )
}

export interface ContactGroup extends ContactView {
  readonly children: readonly ContactGroup[]
}

export const groupRoster = (views: readonly ContactView[], query = ""): readonly ContactGroup[] => {
  const nodes = new Map(views.map((view) => [view.id, { ...view, children: [] as ContactGroup[] }]))
  const roots: ContactGroup[] = []
  for (const view of views) {
    const node = nodes.get(view.id)!
    const parent = AgentV2.resolveSuperior(view.id, view.superior, views, { includePaused: true })
    if (view.id === "owner" || view.id === GOVERNING_ID || !parent || parent.id === GOVERNING_ID) roots.push(node)
    else nodes.get(parent.id)!.children.push(node)
  }
  roots.sort((left, right) => Number(right.id === "owner") - Number(left.id === "owner"))
  if (!query.trim()) return roots
  const matching = new Set(searchRoster(views, query).map((view) => view.id))
  const filter = (nodes: readonly ContactGroup[]): ContactGroup[] =>
    nodes.flatMap((node) => {
      if (matching.has(node.id)) return [node]
      const children = filter(node.children)
      return children.length ? [{ ...node, children }] : []
    })
  return filter(roots)
}

export const groupMembers = (group: ContactGroup): readonly ContactGroup[] =>
  group.children.flatMap((child) => [child, ...groupMembers(child)])

