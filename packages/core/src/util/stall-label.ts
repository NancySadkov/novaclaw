export * as StallLabel from "./stall-label"

export const LABEL_BYTES = 192

const META_SLOTS = 10
const TICK = 0
const CURRENT_SINCE = 1
const CURRENT_ACTIVE = 2
const LAST_LEFT_AT = 3
const PENDING_WRITES = 4
const OLDEST_PENDING_AT = 5
const PHASE_SINCE = 6
const WORK_AT = 7
const WAITING = 8

const CURRENT_OFFSET = META_SLOTS * 8
const LAST_OFFSET = CURRENT_OFFSET + LABEL_BYTES
const PHASE_OFFSET = LAST_OFFSET + LABEL_BYTES

export const BUFFER_BYTES = PHASE_OFFSET + LABEL_BYTES

export const LAYOUT = {
  metaSlots: META_SLOTS,
  tick: TICK,
  currentSince: CURRENT_SINCE,
  currentActive: CURRENT_ACTIVE,
  lastLeftAt: LAST_LEFT_AT,
  pendingWrites: PENDING_WRITES,
  oldestPendingAt: OLDEST_PENDING_AT,
  phaseSince: PHASE_SINCE,
  workAt: WORK_AT,
  waiting: WAITING,
  currentOffset: CURRENT_OFFSET,
  lastOffset: LAST_OFFSET,
  phaseOffset: PHASE_OFFSET,
  labelBytes: LABEL_BYTES,
} as const
export type Layout = typeof LAYOUT

export interface Snapshot {
  readonly tickAt: number
  readonly current?: { readonly label: string; readonly since: number }
  readonly last?: { readonly label: string; readonly leftAt: number }
  readonly phase?: { readonly label: string; readonly since: number }
  readonly pendingWrites: number
  readonly oldestPendingAt?: number
}

interface Slots {
  readonly meta: Float64Array
  readonly bytes: Uint8Array
}

let slots: Slots | undefined
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const pendingStarts: number[] = []

const openPhases: Array<{ readonly label: string; readonly since: number; readonly waiting: boolean }> = []

const publishPhase = () => {
  if (!slots) return
  const top = openPhases.at(-1)
  const stack = openPhases.map((phase) => phase.label).join(" > ")
  writeLabel(slots, PHASE_OFFSET, stack.length <= LABEL_BYTES - 1 ? stack : `…${stack.slice(-(LABEL_BYTES - 8))}`)
  slots.meta[WAITING] = openPhases.some((phase) => phase.waiting) ? 1 : 0
  slots.meta[PHASE_SINCE] = top?.since ?? Date.now()
}


const writeLabel = (target: Slots, offset: number, label: string) => {
  const room = target.bytes.subarray(offset, offset + LABEL_BYTES)
  const written = encoder.encodeInto(label, room.subarray(0, LABEL_BYTES - 1)).written ?? 0
  room[written] = 0
}

const readLabel = (bytes: Uint8Array, offset: number): string => {
  const room = bytes.subarray(offset, offset + LABEL_BYTES)
  const end = room.indexOf(0)
  return decoder.decode(room.slice(0, end < 0 ? LABEL_BYTES : end))
}

export const install = (buffer: SharedArrayBuffer): void => {
  slots = { meta: new Float64Array(buffer, 0, META_SLOTS), bytes: new Uint8Array(buffer) }
  tick()
  publishPhase()
}

export const installed = (): boolean => slots !== undefined

export const tick = (): void => {
  if (slots) slots.meta[TICK] = Date.now()
}

export const enter = (label: string): void => {
  if (!slots) return
  writeLabel(slots, CURRENT_OFFSET, label)
  slots.meta[CURRENT_SINCE] = Date.now()
  slots.meta[CURRENT_ACTIVE] = 1
}

export const leave = (): void => {
  if (!slots || slots.meta[CURRENT_ACTIVE] !== 1) return
  slots.bytes.copyWithin(LAST_OFFSET, CURRENT_OFFSET, CURRENT_OFFSET + LABEL_BYTES)
  slots.meta[CURRENT_ACTIVE] = 0
  slots.meta[LAST_LEFT_AT] = Date.now()
}

export const within = <A>(label: string, run: () => A): A => {
  if (!slots) return run()
  enter(label)
  try {
    return run()
  } finally {
    leave()
  }
}

let lastWorkAt = Date.now()

export const worked = (): void => {
  lastWorkAt = Date.now()
  if (slots) slots.meta[WORK_AT] = lastWorkAt
}

export const workedAt = (): number => lastWorkAt

export const waiting = (): boolean => openPhases.some((phase) => phase.waiting)

export const enterPhase = (label: string, options: { readonly waiting?: boolean } = {}): (() => void) => {
  const entry = { label, since: Date.now(), waiting: options.waiting === true }
  openPhases.push(entry)
  publishPhase()
  worked()
  let left = false
  return () => {
    if (left) return
    left = true
    const index = openPhases.lastIndexOf(entry)
    if (index >= 0) openPhases.splice(index, 1)
    publishPhase()
    worked()
  }
}

export const openPhaseLabels = (): readonly string[] => openPhases.map((phase) => phase.label)

export const writeQueued = (): (() => void) => {
  if (!slots) return () => {}
  const at = Date.now()
  pendingStarts.push(at)
  const target = slots
  const publish = () => {
    target.meta[PENDING_WRITES] = pendingStarts.length
    target.meta[OLDEST_PENDING_AT] = pendingStarts[0] ?? 0
  }
  publish()
  let settled = false
  return () => {
    if (settled) return
    settled = true
    const index = pendingStarts.indexOf(at)
    if (index >= 0) pendingStarts.splice(index, 1)
    publish()
  }
}

export const read = (buffer: SharedArrayBuffer): Snapshot => {
  const meta = new Float64Array(buffer, 0, META_SLOTS)
  const bytes = new Uint8Array(buffer)
  const last = readLabel(bytes, LAST_OFFSET)
  const phaseLabel = readLabel(bytes, PHASE_OFFSET)
  return {
    tickAt: meta[TICK]!,
    ...(meta[CURRENT_ACTIVE] === 1
      ? { current: { label: readLabel(bytes, CURRENT_OFFSET), since: meta[CURRENT_SINCE]! } }
      : {}),
    ...(last === "" ? {} : { last: { label: last, leftAt: meta[LAST_LEFT_AT]! } }),
    ...(phaseLabel === "" ? {} : { phase: { label: phaseLabel, since: meta[PHASE_SINCE]! } }),
    pendingWrites: meta[PENDING_WRITES]!,
    ...(meta[OLDEST_PENDING_AT]! > 0 ? { oldestPendingAt: meta[OLDEST_PENDING_AT]! } : {}),
  }
}
