
export interface DisposeFailure {
  readonly name: string
  readonly error: unknown
}

interface Entry {
  readonly name: string
  readonly dispose: (directory: string) => Promise<void>
}

const disposers = new Set<Entry>()

export function registerDisposer(name: string, dispose: (directory: string) => Promise<void>) {
  const entry: Entry = { name, dispose }
  disposers.add(entry)
  return () => {
    disposers.delete(entry)
  }
}

export async function disposeInstance(directory: string): Promise<ReadonlyArray<DisposeFailure>> {
  const entries = [...disposers]
  const results = await Promise.allSettled(entries.map((entry) => entry.dispose(directory)))
  const failures: DisposeFailure[] = []
  for (const [index, result] of results.entries())
    if (result.status === "rejected") failures.push({ name: entries[index]!.name, error: result.reason })
  return failures
}

export const describeDisposeFailures = (failures: ReadonlyArray<DisposeFailure>): ReadonlyArray<string> =>
  failures.map(
    (failure) =>
      `${failure.name} (${failure.error instanceof Error ? failure.error.message : String(failure.error)})`,
  )
