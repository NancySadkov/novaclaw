export * as SessionMapRetention from "./session-map-retention"

import { Effect } from "effect"

const DEFAULT_FORGIVENESS_MS = 5 * 60 * 1000

export interface Store {
  readonly delete: (sessionID: string) => boolean
}

export interface Options {
  readonly now?: () => number
  readonly forgivenessMs?: number
}

export interface Interface {
  readonly withSession: <A, E, R>(sessionID: string, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly acquire: (sessionID: string) => void
  readonly release: (sessionID: string) => void
}

export const make = (stores: readonly Store[], options?: Options): Interface => {
  const now = options?.now ?? (() => Date.now())
  const forgivenessMs = options?.forgivenessMs ?? DEFAULT_FORGIVENESS_MS
  const active = new Map<string, number>()
  const blockedAt = new Map<string, number>()

  const evict = (sessionID: string) => {
    blockedAt.delete(sessionID)
    for (const store of stores) store.delete(sessionID)
  }

  const sweep = (at: number) => {
    const stale: string[] = []
    for (const [sessionID, since] of blockedAt) {
      if (active.has(sessionID) || at - since <= forgivenessMs) continue
      stale.push(sessionID)
    }
    for (const sessionID of stale) evict(sessionID)
  }

  const acquire = (sessionID: string) => {
    const at = now()
    sweep(at)
    active.set(sessionID, (active.get(sessionID) ?? 0) + 1)
    blockedAt.delete(sessionID)
  }

  const release = (sessionID: string) => {
    const count = active.get(sessionID)
    if (count === undefined) return
    if (count > 1) {
      active.set(sessionID, count - 1)
      return
    }
    active.delete(sessionID)
    blockedAt.set(sessionID, now())
    sweep(now())
  }

  const withSession: Interface["withSession"] = (sessionID, effect) =>
    Effect.acquireUseRelease(
      Effect.sync(() => acquire(sessionID)),
      () => effect,
      () => Effect.sync(() => release(sessionID)),
    )

  return { withSession, acquire, release }
}
