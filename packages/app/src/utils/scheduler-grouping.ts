
import type { SchedulerDevice } from "./scheduler-api"

export type SchedulerEntryState = "interactive" | "batch" | "midTurn" | "waiting"

export const ENTRY_STATE_ORDER: Readonly<Record<SchedulerEntryState, number>> = {
  interactive: 0,
  batch: 1,
  midTurn: 2,
  waiting: 3,
}

export const INHERITED_MODEL = "inherited"
export const INHERITED_MODEL_LABEL = "Inherited model"

export const UNRESOLVED_MODEL = "unresolved"
export const UNRESOLVED_MODEL_LABEL = "Unknown session"

export interface SchedulerSessionRef {
  readonly modelKey: string
  readonly label: string
  readonly title?: string
  readonly agent?: string
  readonly href?: string
}

export interface SchedulerPlacement {
  readonly modelKey: string
  readonly label: string
}

export interface SchedulerSubstitution {
  readonly assignedKey: string
  readonly assignedLabel: string
}

export const modelLabelForDeviceKey = (deviceKey: string): string => {
  const slash = deviceKey.indexOf("/")
  return slash <= 0 || slash === deviceKey.length - 1 ? deviceKey : deviceKey.slice(slash + 1)
}

export const placementForDeviceKey = (
  deviceKey: string,
  catalogue: (ref: { readonly providerID: string; readonly id: string }) => { readonly name?: string } | undefined,
): SchedulerPlacement | undefined => {
  const slash = deviceKey.indexOf("/")
  if (slash <= 0 || slash === deviceKey.length - 1) return undefined
  const named = catalogue({ providerID: deviceKey.slice(0, slash), id: deviceKey.slice(slash + 1) })
  if (named === undefined) return undefined
  const label = named.name?.trim()
  return { modelKey: deviceKey, label: label === undefined || label === "" ? modelLabelForDeviceKey(deviceKey) : label }
}

export interface SchedulerModelEntry {
  readonly id: string
  readonly state: SchedulerEntryState
  readonly deviceKey: string
  readonly deviceLabel: string
  readonly queuePosition?: number
  readonly session: SchedulerSessionRef | undefined
  readonly substitution?: SchedulerSubstitution
  readonly holdMs?: number
}

export type SchedulerModelState = "idle" | "connecting" | "generating" | "retrying"

export interface SchedulerAssignedModel {
  readonly modelKey: string
  readonly label: string
  readonly officers: readonly string[]
  readonly state: SchedulerModelState
}

export interface SchedulerModelGroup {
  readonly key: string
  readonly label: string
  readonly entries: readonly SchedulerModelEntry[]
  readonly deviceKeys: readonly string[]
  readonly waiting: readonly string[]
  readonly inFlight: number
  readonly substituted: number
  readonly counts: Readonly<Record<SchedulerEntryState, number>>
  readonly officers: readonly string[]
  readonly state: SchedulerModelState
}

const emptyCounts = (): Record<SchedulerEntryState, number> => ({
  interactive: 0,
  batch: 0,
  midTurn: 0,
  waiting: 0,
})

export const groupSchedulerByModel = (
  devices: readonly SchedulerDevice[],
  resolve: (sessionID: string) => SchedulerSessionRef | undefined,
  placement?: (deviceKey: string) => SchedulerPlacement | undefined,
  assigned?: readonly SchedulerAssignedModel[],
): readonly SchedulerModelGroup[] => {
  const groups = new Map<
    string,
    {
      label: string
      deviceKeys: Set<string>
      entries: SchedulerModelEntry[]
      waiting: string[]
      inFlight: number
      substituted: number
      counts: Record<SchedulerEntryState, number>
      officers: readonly string[]
      state: SchedulerModelState
    }
  >()

  const substitutionOf = (
    session: SchedulerSessionRef | undefined,
    onModel: SchedulerPlacement | undefined,
  ): SchedulerSubstitution | undefined => {
    if (session === undefined || onModel === undefined) return undefined
    if (session.modelKey === INHERITED_MODEL) return undefined
    if (session.modelKey === onModel.modelKey) return undefined
    return { assignedKey: session.modelKey, assignedLabel: session.label }
  }

  const seen = new Set<string>()
  const push = (
    device: (typeof devices)[number],
    placed: SchedulerPlacement | undefined,
    id: string,
    state: SchedulerEntryState,
  ) => {
    if (seen.has(id)) return
    const session = resolve(id)
    seen.add(id)
    const key = placed?.modelKey ?? session?.modelKey ?? UNRESOLVED_MODEL
    const group = groups.get(key) ?? {
      label: placed?.label ?? session?.label ?? UNRESOLVED_MODEL_LABEL,
      deviceKeys: new Set<string>(),
      entries: [],
      waiting: [],
      inFlight: 0,
      substituted: 0,
      counts: emptyCounts(),
      officers: assigned?.find((model) => model.modelKey === key)?.officers ?? [],
      state: assigned?.find((model) => model.modelKey === key)?.state ?? "generating",
    }
    groups.set(key, group)
    group.deviceKeys.add(device.deviceKey)
    group.counts[state] += 1
    if (state === "waiting") group.waiting.push(id)
    if (state === "interactive" || state === "batch") group.inFlight += 1
    const substitution = substitutionOf(session, placed)
    if (substitution !== undefined) group.substituted += 1
    const hold = device.inFlightHoldMs?.[id]
    const position = (device.queue ?? []).indexOf(id)
    group.entries.push({
      id,
      state,
      deviceKey: device.deviceKey,
      deviceLabel: placed?.label ?? modelLabelForDeviceKey(device.deviceKey),
      ...(position < 0 || state === "interactive" || state === "batch" ? {} : { queuePosition: position + 1 }),
      session,
      ...(substitution === undefined ? {} : { substitution }),
      ...(hold === undefined ? {} : { holdMs: hold }),
    })
  }

  for (const device of devices) {
    const placed = placement?.(device.deviceKey)
    for (const id of device.inFlightInteractive) push(device, placed, id, "interactive")
    for (const id of device.inFlightBatch) push(device, placed, id, "batch")
    for (const id of device.inFlightMidTurn ?? []) push(device, placed, id, "midTurn")
  }
  for (const device of devices) {
    const placed = placement?.(device.deviceKey)
    for (const id of device.waiting) push(device, placed, id, "waiting")
  }
  for (const model of assigned ?? []) {
    if (groups.has(model.modelKey)) continue
    groups.set(model.modelKey, {
      label: model.label,
      deviceKeys: new Set<string>(),
      entries: [],
      waiting: [],
      inFlight: 0,
      substituted: 0,
      counts: emptyCounts(),
      officers: model.officers,
      state: model.state,
    })
  }

  return [...groups.entries()]
    .map(([key, group]) => ({
      key,
      label: group.label,
      deviceKeys: [...group.deviceKeys],
      entries: [...group.entries].sort(
        (a, b) => ENTRY_STATE_ORDER[a.state] - ENTRY_STATE_ORDER[b.state] || a.id.localeCompare(b.id),
      ),
      waiting: group.waiting,
      inFlight: group.inFlight,
      substituted: group.substituted,
      counts: group.counts,
      officers: group.officers,
      state: group.state,
    }))
    .sort((a, b) => {
      if (a.inFlight !== b.inFlight) return b.inFlight - a.inFlight
      if (a.waiting.length !== b.waiting.length) return b.waiting.length - a.waiting.length
      return a.label.localeCompare(b.label)
    })
}

export const liveModelKeyBySession = (
  devices: readonly SchedulerDevice[],
  placement?: (deviceKey: string) => SchedulerPlacement | undefined,
): ReadonlyMap<string, string> => {
  const out = new Map<string, string>()
  for (const device of devices) {
    const placed = placement?.(device.deviceKey)
    if (placed === undefined) continue
    const slash = placed.modelKey.indexOf("/")
    if (slash <= 0 || slash === placed.modelKey.length - 1) continue
    const key = `${placed.modelKey.slice(0, slash)}:${placed.modelKey.slice(slash + 1)}`
    for (const id of [...device.inFlightInteractive, ...device.inFlightBatch, ...device.waiting]) out.set(id, key)
  }
  return out
}