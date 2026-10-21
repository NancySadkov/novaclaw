export * as ModelHealth from "./model-health"


export const WINDOW_MS = 10 * 60_000

export const THRESHOLD = 2

export interface Ref {
  readonly providerID: string
  readonly id: string
}

export const key = (ref: Ref): string => `${ref.providerID}/${ref.id}`

export const isSick = (failures: readonly number[], at: number): boolean =>
  failures.filter((when) => at - when <= WINDOW_MS).length >= THRESHOLD

export const fresh = (failures: readonly number[], at: number): number[] =>
  failures.filter((when) => at - when <= WINDOW_MS)

const state = new Map<string, number[]>()

const retiredModels = new Set<string>()

export const failed = (ref: Ref, at: number): void => {
  const id = key(ref)
  state.set(id, [...fresh(state.get(id) ?? [], at), at])
}

export const succeeded = (ref: Ref): void => {
  state.delete(key(ref))
  retiredModels.delete(key(ref))
}

export const retired = (ref: Ref): void => {
  retiredModels.add(key(ref))
}

export const sick = (ref: Ref, at: number): boolean =>
  retiredModels.has(key(ref)) || isSick(state.get(key(ref)) ?? [], at)

export const isRetired = (ref: Ref): boolean => retiredModels.has(key(ref))

export const reset = (): void => {
  state.clear()
  retiredModels.clear()
}

export const failures = (ref: Ref, at: number): number => fresh(state.get(key(ref)) ?? [], at).length
