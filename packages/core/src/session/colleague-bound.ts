export * as ColleagueBound from "./colleague-bound"

export const HOP_CAP = 4

export const RATE_LIMIT = 8

export const RATE_WINDOW_MS = 10 * 60_000

export const nextHop = (incoming: number | undefined): number => (incoming === undefined ? 0 : incoming) + 1

export const exceedsHopCap = (hop: number): boolean => hop > HOP_CAP

export const fresh = (sent: readonly number[], at: number): number[] =>
  sent.filter((when) => at - when <= RATE_WINDOW_MS)

export const overRate = (sent: readonly number[], at: number): boolean => fresh(sent, at).length >= RATE_LIMIT

const sent = new Map<string, number[]>()

export const record = (sender: string, at: number): void => {
  sent.set(sender, [...fresh(sent.get(sender) ?? [], at), at])
}

export const hasCapacityFor = (sender: string, at: number, count: number): boolean =>
  fresh(sent.get(sender) ?? [], at).length + count <= RATE_LIMIT

export const recordMany = (sender: string, at: number, count: number): void => {
  for (let index = 0; index < count; index += 1) record(sender, at)
}


export const extendPath = (incoming: ReadonlyArray<string> | undefined, sender: string | undefined): string[] => {
  const path = [...(incoming ?? [])]
  if (sender !== undefined && sender !== "") path.push(sender)
  return path
}

export const closesCycle = (input: {
  readonly path: ReadonlyArray<string>
  readonly target: string
  readonly answering: boolean
  readonly room?: ReadonlyArray<string> | undefined
}): boolean => {
  if (input.answering) return false
  if (input.room !== undefined && input.room.includes(input.target)) return false
  return input.path.includes(input.target)
}

export const rateExceeded = (sender: string, at: number): boolean => overRate(sent.get(sender) ?? [], at)

export const recent = (sender: string, at: number): number => fresh(sent.get(sender) ?? [], at).length

export const reset = (): void => {
  sent.clear()
}
