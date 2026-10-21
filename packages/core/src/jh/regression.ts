export * as JhRegression from "./regression"


export interface TestEntry {
  readonly command: string
  readonly expect?: string
  readonly depsDigest: string
  readonly failures: number
  readonly suspect: boolean
  readonly unsanitized: boolean
}

export interface Registry {
  readonly register: (input: {
    readonly command: string
    readonly expect?: string
    readonly depsDigest: string
  }) => void
  readonly staleTests: (digestOf: (command: string) => string) => ReadonlyArray<TestEntry>
  readonly recordResult: (command: string, ok: boolean, depsDigest: string) => void
  readonly markSuspect: (command: string) => void
  readonly markUnsanitized: (command: string) => void
  readonly all: () => ReadonlyArray<TestEntry>
  readonly prune: (productExists: (command: string) => boolean) => void
}

export const normalizeCommand = (command: string): string => command.trim().replace(/\s+/g, " ")

export function registry(saved?: ReadonlyArray<TestEntry>): Registry {
  const tests = new Map<string, TestEntry>(saved?.map((entry) => [entry.command, { ...entry }]))

  const register: Registry["register"] = ({ command, expect, depsDigest }) => {
    const key = normalizeCommand(command)
    if (key === "") return
    const prev = tests.get(key)
    tests.set(key, {
      command: key,
      expect: expect ?? prev?.expect,
      depsDigest,
      failures: 0,
      suspect: false,
      unsanitized: false,
    })
  }

  const staleTests: Registry["staleTests"] = (digestOf) => {
    const out: TestEntry[] = []
    for (const e of tests.values()) if (digestOf(e.command) !== e.depsDigest) out.push(e)
    return out
  }

  const recordResult: Registry["recordResult"] = (command, ok, depsDigest) => {
    const key = normalizeCommand(command)
    const prev = tests.get(key)
    if (!prev) return
    tests.set(key, { ...prev, depsDigest, failures: ok ? 0 : prev.failures + 1 })
  }

  const markSuspect: Registry["markSuspect"] = (command) => {
    const key = normalizeCommand(command)
    const prev = tests.get(key)
    if (prev) tests.set(key, { ...prev, suspect: true })
  }

  const markUnsanitized: Registry["markUnsanitized"] = (command) => {
    const key = normalizeCommand(command)
    const prev = tests.get(key)
    if (prev) tests.set(key, { ...prev, unsanitized: true })
  }

  const all: Registry["all"] = () => [...tests.values()]

  const prune: Registry["prune"] = (productExists) => {
    for (const key of [...tests.keys()]) if (!productExists(key)) tests.delete(key)
  }

  return { register, staleTests, recordResult, markSuspect, markUnsanitized, all, prune }
}
