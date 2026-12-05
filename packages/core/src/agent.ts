export * as AgentV2 from "./agent"

import { makeLocationNode } from "./effect/app-node"
import { Array, Context, Effect, Layer, Types } from "effect"
import { Agent } from "@novaclaw/schema/agent"
import { State } from "./state"

export const ID = Agent.ID
export type ID = typeof ID.Type
export const BUILD_ID = ID.make("build")

export const NOVA_ID = ID.make("nova")
export const OWNER_ID = ID.make("owner")

export const DEFAULT_COLLEAGUE_ID = NOVA_ID

export const PROTECTED_IDS: ReadonlySet<string> = new Set([NOVA_ID, OWNER_ID])

export const isProtected = (id: string): boolean => PROTECTED_IDS.has(id)

export type ConfigWriter = "operator" | "instance"

export const PROTECTED_TUNABLE: ReadonlySet<string> = new Set(["toolLabels"])

export const protectedTunableKeys = (fragment: Record<string, unknown>): string[] =>
  Object.keys(fragment).filter((key) => PROTECTED_TUNABLE.has(key))

export const PROTECTED_NEVER: ReadonlySet<string> = new Set(["directory"])

export const protectedRefusedKeys = (fragment: Record<string, unknown>, writer: ConfigWriter = "instance"): string[] =>
  Object.keys(fragment).filter(
    (key) => PROTECTED_NEVER.has(key) || (writer !== "operator" && !PROTECTED_TUNABLE.has(key)),
  )

export const mayStaff = (agentID: string | undefined): boolean => agentID === NOVA_ID

type Named = { readonly id: string; readonly name?: string | undefined }

const folded = (text: string): string => text.trim().toLowerCase()

export const mintID = (): ID => ID.make(`agt_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`)

export const nameOf = (id: string, roster: ReadonlyArray<Named>): string =>
  roster.find((agent) => String(agent.id) === id)?.name?.trim() || id

export const findByAddress = <A extends Named>(roster: ReadonlyArray<A>, address: string): A | undefined => {
  const wanted = folded(address)
  if (wanted === "") return undefined
  return (
    roster.find((agent) => folded(agent.name ?? "") === wanted) ??
    roster.find((agent) => folded(String(agent.id)) === wanted)
  )
}

export const idOf = (roster: ReadonlyArray<Named>, address: string): string =>
  String(findByAddress(roster, address)?.id ?? address.trim())

export const nameTakenBy = (roster: ReadonlyArray<Named>, name: string, exceptID: string): Named | undefined => {
  const wanted = folded(name)
  if (wanted === "") return undefined
  return roster.find((agent) => String(agent.id) !== exceptID && folded(agent.name ?? "") === wanted)
}


export const resolveSuperior = <
  T extends {
    readonly id: string
    readonly superior?: string | undefined
    readonly mode?: string
    readonly hidden?: boolean
    readonly service?: boolean | undefined
    readonly paused?: boolean | undefined
    readonly kind?: Kind | undefined
  },
>(
  selfID: string,
  configured: string | undefined,
  roster: ReadonlyArray<T>,
  options: { readonly includePaused?: boolean } = {},
): T | undefined => {
  const byID = new Map(roster.map((agent) => [String(agent.id), agent]))
  if (selfID === OWNER_ID || selfID === NOVA_ID) return byID.get(OWNER_ID)
  const fallback = byID.get(NOVA_ID)
  const requested = configured ?? NOVA_ID
  if (requested === selfID) return fallback
  const superior = byID.get(requested)
  if (
    superior === undefined ||
    !isColleague(superior) ||
    kindOf(superior) === "chat" ||
    (superior.paused === true && !options.includePaused)
  )
    return fallback
  const seen = new Set([selfID])
  let cursor: T | undefined = superior
  while (cursor !== undefined && String(cursor.id) !== NOVA_ID && String(cursor.id) !== OWNER_ID) {
    const id = String(cursor.id)
    if (seen.has(id)) return fallback
    seen.add(id)
    cursor = byID.get(String(cursor.superior ?? NOVA_ID))
    if (cursor === undefined || (cursor.paused === true && !options.includePaused)) return fallback
  }
  return superior
}

export const POSTURE_IDS: ReadonlySet<string> = new Set([ID.make("build"), ID.make("plan")])

export const isColleague = (agent: {
  readonly id: string
  readonly mode?: string
  readonly hidden?: boolean
  readonly service?: boolean | undefined
}): boolean =>
  agent.mode !== "subagent" &&
  !agent.hidden &&
  !agent.service &&
  !POSTURE_IDS.has(agent.id) &&
  !RETIRED_ROLE_IDS.has(agent.id)

export const RETIRED_ROLE_IDS: ReadonlySet<string> = new Set(["general", "explore", "messenger", "recipe"])

export const isOfficer = (agent: {
  readonly id: string
  readonly mode?: string
  readonly hidden?: boolean
  readonly service?: boolean | undefined
  readonly kind?: Kind | undefined
}): boolean => isColleague(agent) && kindOf(agent) === "agent"

export const directReports = (id: string, roster: readonly Info[]): Info[] =>
  roster.filter(
    (candidate) =>
      candidate.id !== id &&
      isOfficer(candidate) &&
      resolveSuperior(candidate.id, candidate.superior, roster, { includePaused: true })?.id === id,
  )

export const effectivePaused = <
  T extends {
    readonly id: string
    readonly superior?: string | undefined
    readonly mode?: string
    readonly hidden?: boolean
    readonly service?: boolean | undefined
    readonly paused?: boolean | undefined
  },
>(
  roster: ReadonlyArray<T>,
): ReadonlySet<string> => {
  const byID = new Map(roster.map((agent) => [String(agent.id), agent]))
  const memo = new Map<string, boolean>()
  const paused = (id: string, seen: Set<string>): boolean => {
    const cached = memo.get(id)
    if (cached !== undefined) return cached
    const node = byID.get(id)
    if (node === undefined || seen.has(id)) return false
    seen.add(id)
    const superior = resolveSuperior(id, node.superior, roster, { includePaused: true })
    const inherited = superior !== undefined && String(superior.id) !== id && paused(String(superior.id), seen)
    const value = node.paused === true || (node.paused !== false && inherited)
    memo.set(id, value)
    return value
  }
  const pausedIDs = new Set<string>()
  for (const agent of roster)
    if (agent.paused === true || (isColleague(agent) && paused(String(agent.id), new Set())))
      pausedIDs.add(String(agent.id))
  return pausedIDs
}

type StoredPauseLayer = {
  readonly superior?: string | undefined
  readonly disabled?: boolean | undefined
  readonly mode?: string | undefined
  readonly hidden?: boolean | undefined
  readonly kind?: Kind | undefined
}

export const rosterFromStored = (stored: Readonly<Record<string, readonly StoredPauseLayer[]>>) => {
  const nodes = Object.entries(stored).map(([id, layers]) => {
    const folded = layers.reduce<StoredPauseLayer>((carry, layer) => ({ ...carry, ...layer }), {})
    return {
      id,
      superior: folded.superior,
      paused: folded.disabled,
      ...(folded.mode === undefined ? {} : { mode: folded.mode }),
      ...(folded.hidden === undefined ? {} : { hidden: folded.hidden }),
      ...(folded.kind === undefined ? {} : { kind: folded.kind }),
    }
  })
  if (!nodes.some((node) => node.id === NOVA_ID)) nodes.push({ id: NOVA_ID, superior: OWNER_ID, paused: undefined })
  return nodes
}

export const effectivePausedFromStored = (
  stored: Readonly<Record<string, readonly StoredPauseLayer[]>>,
): ReadonlySet<string> => effectivePaused(rosterFromStored(stored))

export const subtreeOf = <
  T extends {
    readonly id: string
    readonly superior?: string | undefined
    readonly mode?: string
    readonly hidden?: boolean
    readonly service?: boolean | undefined
    readonly kind?: Kind | undefined
  },
>(
  root: string,
  roster: ReadonlyArray<T>,
): ReadonlySet<string> => {
  const out = new Set<string>([root])
  let grew = true
  while (grew) {
    grew = false
    for (const node of roster) {
      const id = String(node.id)
      if (out.has(id)) continue
      const superior = resolveSuperior(id, node.superior, roster, { includePaused: true })
      if (superior !== undefined && out.has(String(superior.id))) {
        out.add(id)
        grew = true
      }
    }
  }
  return out
}

export const governs = <
  T extends {
    readonly id: string
    readonly superior?: string | undefined
    readonly mode?: string
    readonly hidden?: boolean
    readonly service?: boolean | undefined
    readonly kind?: Kind | undefined
  },
>(
  self: string,
  target: string,
  roster: ReadonlyArray<T>,
): boolean => subtreeOf(self, roster).has(target)

export const reportsToOwner = (
  id: string,
  roster: readonly Info[],
  options: { readonly includePaused?: boolean } = {},
): boolean => {
  const info = roster.find((agent) => String(agent.id) === id)
  if (info === undefined) return false
  const superior = resolveSuperior(id, info.superior, roster, options)
  return superior !== undefined && String(superior.id) === String(OWNER_ID)
}

export type Kind = "agent" | "chat" | "human"

export const kindOf = (info: { readonly kind?: unknown } | undefined): Kind => {
  const declared = info?.kind
  return declared === "chat" || declared === "human" ? declared : "agent"
}

export const isHuman = (info: Parameters<typeof kindOf>[0]): boolean => kindOf(info) === "human"

export const operationModeOf = (
  info:
    | ({ readonly operationMode?: "interactive" | "unattended" | undefined } & Parameters<typeof kindOf>[0])
    | undefined,
): "interactive" | "unattended" | undefined => (kindOf(info) === "agent" ? info?.operationMode : "interactive")

export const Color = Agent.Color

export const Info = Agent.Info
export type Info = Agent.Info

export interface Selection {
  readonly id: ID
  readonly info: Info | undefined
}

type Data = {
  agents: Map<ID, Types.DeepMutable<Info>>
  default?: ID
}

export type Draft = {
  list: () => readonly Info[]
  get: (id: ID) => Info | undefined
  default: (id: ID | undefined) => void
  update: (id: ID, fn: (agent: Types.DeepMutable<Info>) => void) => void
  remove: (id: ID) => void
}

export interface Interface extends State.Transformable<Draft> {
  readonly get: (id: ID) => Effect.Effect<Info | undefined>
  readonly default: () => Effect.Effect<Info | undefined>
  readonly resolve: (id?: ID | string) => Effect.Effect<Info | undefined>
  readonly select: (id?: ID | string) => Effect.Effect<Selection>
  readonly all: () => Effect.Effect<Info[]>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/Agent") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const state = State.create<Data, Draft>({
      initial: () => ({ agents: new Map() }),
      draft: (draft) => ({
        list: () => Array.fromIterable(draft.agents.values()) as Info[],
        get: (id) => draft.agents.get(id),
        default: (id) => {
          draft.default = id
        },
        update: (id, fn) => {
          if (RETIRED_ROLE_IDS.has(id)) return
          const current = draft.agents.get(id) ?? (Info.empty(id) as Types.DeepMutable<Info>)
          if (!draft.agents.has(id)) draft.agents.set(id, current)
          fn(current)
          current.id = id
          if (id === NOVA_ID) current.superior = OWNER_ID
          if (id === OWNER_ID) {
            current.kind = "human"
            current.superior = OWNER_ID
            current.mode = "primary"
            current.hidden = false
            current.paused = false
          }
        },
        remove: (id) => {
          draft.agents.delete(id)
        },
      }),
    })
    const selectable = (agent: Info | undefined) =>
      agent && !isHuman(agent) && agent.mode !== "subagent" && !agent.hidden && agent.paused !== true
        ? agent
        : undefined
    const selectedOfficer = (agent: Info | undefined) => (agent && isColleague(agent) ? selectable(agent) : undefined)
    const selectedDefault = () => {
      const data = state.get()
      const configured = data.default ? selectedOfficer(data.agents.get(data.default)) : undefined
      if (configured) return configured
      const nova = selectedOfficer(data.agents.get(DEFAULT_COLLEAGUE_ID))
      if (nova) return nova
      for (const agent of data.agents.values()) {
        const fallback = selectedOfficer(agent)
        if (fallback) return fallback
      }
      for (const agent of data.agents.values()) {
        const fallback = selectable(agent)
        if (fallback) return fallback
      }
    }

    return Service.of({
      transform: state.transform,
      reload: state.reload,
      get: Effect.fn("AgentV2.get")(function* (id) {
        return state.get().agents.get(id)
      }),
      default: Effect.fn("AgentV2.default")(function* () {
        return selectedDefault()
      }),
      resolve: Effect.fn("AgentV2.resolve")(function* (id) {
        if (id !== undefined) return state.get().agents.get(ID.make(id))
        return selectedDefault()
      }),
      select: Effect.fn("AgentV2.select")(function* (id) {
        if (id !== undefined) {
          const selected = ID.make(id)
          return { id: selected, info: state.get().agents.get(selected) }
        }
        const info = selectedDefault()
        return { id: info?.id ?? DEFAULT_COLLEAGUE_ID, info }
      }),
      all: Effect.fn("AgentV2.all")(function* () {
        return Array.fromIterable(state.get().agents.values())
      }),
    })
  }),
)

export const locationLayer = layer

export const node = makeLocationNode({ service: Service, layer, deps: [] })
