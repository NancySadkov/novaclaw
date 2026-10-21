export * as WorkerRegistry from "./worker-registry"


export interface Entry {
  readonly pid: number
  readonly sessionID: string
  readonly startedAt: number
}

const live = new Map<number, Entry>()

export const register = (input: { readonly pid: number; readonly sessionID: string; readonly at: number }) => {
  const entry: Entry = { pid: input.pid, sessionID: input.sessionID, startedAt: input.at }
  live.set(input.pid, entry)
  let released = false
  return () => {
    if (released) return
    released = true
    if (live.get(input.pid) === entry) live.delete(input.pid)
  }
}

export const entries = (): ReadonlyArray<Entry> => [...live.values()]

export const pids = (): ReadonlyArray<number> => [...live.keys()]

export const count = (): number => live.size

export const reset = (): void => {
  live.clear()
}
