import type { Digest } from "./release-hashes"

export interface ReleaseEntry {
  readonly version: string
  readonly released: string
  readonly supersedes: string | null
  readonly artifacts: readonly Digest[]
}

export interface Manifest {
  readonly schema: 1
  readonly releases: readonly ReleaseEntry[]
}

export const EMPTY: Manifest = { schema: 1, releases: [] }

export function addRelease(
  manifest: Manifest,
  input: { readonly version: string; readonly released: string; readonly artifacts: readonly Digest[] },
): Manifest {
  if (input.artifacts.length === 0)
    throw new Error(`refusing to record ${input.version} with no artifacts — an entry nobody can download`)
  const clash = manifest.releases.find((r) => r.version === input.version)
  if (clash)
    throw new Error(
      `${input.version} is already recorded (released ${clash.released}). The manifest is append-only: ` +
        `a rollback target that can be rewritten is not a rollback target.`,
    )
  const entry: ReleaseEntry = {
    version: input.version,
    released: input.released,
    supersedes: manifest.releases[0]?.version ?? null,
    artifacts: [...input.artifacts].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  }
  return { schema: 1, releases: [entry, ...manifest.releases] }
}

export function rollbackTargetFor(manifest: Manifest, version: string): ReleaseEntry | undefined {
  const index = manifest.releases.findIndex((r) => r.version === version)
  if (index < 0) return undefined
  return manifest.releases[index + 1]
}

export function render(manifest: Manifest): string {
  return JSON.stringify(manifest, null, 2) + "\n"
}
