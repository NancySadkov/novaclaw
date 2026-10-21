export * as JhArtifact from "./artifact"


import type { JhStep } from "./step"
import { Hash } from "../util/hash"

export interface Stored {
  readonly id: string
  readonly type: JhStep.ArtifactType
  readonly hash: string
  readonly content: string
}

export interface Store {
  readonly put: (ref: JhStep.ArtifactRef, content: string) => Stored
  readonly get: (id: string) => Stored | undefined
  readonly has: (id: string) => boolean
  readonly ids: () => ReadonlySet<string>
  readonly snapshot: () => ReadonlyArray<Stored>
}

export function memory(seed?: ReadonlyArray<Stored>): Store {
  const map = new Map<string, Stored>()
  if (seed) for (const s of seed) map.set(s.id, s)
  return {
    put: (ref, content) => {
      const stored: Stored = { id: ref.id, type: ref.type, hash: Hash.sha256(content), content }
      map.set(ref.id, stored)
      return stored
    },
    get: (id) => map.get(id),
    has: (id) => map.has(id),
    ids: () => new Set(map.keys()),
    snapshot: () => [...map.values()],
  }
}
