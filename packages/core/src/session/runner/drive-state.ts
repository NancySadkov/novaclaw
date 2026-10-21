export * as SessionDriveState from "./drive-state"

import { Context, Effect, Layer } from "effect"
import { makeGlobalNode } from "../../effect/app-node"
import { SessionMapRetention } from "./session-map-retention"

export interface Snapshot {
  readonly request?: {
    readonly asked: boolean
    readonly limit?: number
    readonly named?: ReadonlyArray<string>
  }
  readonly opened: ReadonlyArray<string>
  readonly attempted: ReadonlyArray<string>
  readonly barren?: { readonly barren: number; readonly lastOpened: number }
  readonly compactionRetryAt?: number
}

export const empty: Snapshot = {
  opened: [],
  attempted: [],
}

const stringArray = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

export const decode = (raw: unknown): Snapshot | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined
  const value = raw as Record<string, unknown>
  if (!stringArray(value.opened) || !stringArray(value.attempted)) return undefined
  if (value.compactionRetryAt !== undefined && typeof value.compactionRetryAt !== "number") return undefined
  let request: Snapshot["request"]
  if (value.request !== undefined) {
    const r = value.request as Record<string, unknown> | null
    if (typeof r !== "object" || r === null || typeof r.asked !== "boolean") return undefined
    if (r.limit !== undefined && typeof r.limit !== "number") return undefined
    if (r.named !== undefined && !stringArray(r.named)) return undefined
    request = {
      asked: r.asked,
      ...(r.limit === undefined ? {} : { limit: r.limit }),
      ...(r.named === undefined ? {} : { named: r.named }),
    }
  }
  let barren: Snapshot["barren"]
  if (value.barren !== undefined) {
    const b = value.barren as Record<string, unknown> | null
    if (typeof b !== "object" || b === null || typeof b.barren !== "number" || typeof b.lastOpened !== "number")
      return undefined
    barren = { barren: b.barren, lastOpened: b.lastOpened }
  }
  return {
    ...(request === undefined ? {} : { request }),
    opened: value.opened,
    attempted: value.attempted,
    ...(barren === undefined ? {} : { barren }),
    ...(value.compactionRetryAt === undefined ? {} : { compactionRetryAt: value.compactionRetryAt }),
  }
}

export interface Interface {
  readonly load: (sessionID: string) => Effect.Effect<Snapshot>
  readonly save: (sessionID: string, snapshot: Snapshot) => Effect.Effect<void>
  readonly withSession: <A, E, R>(sessionID: string, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly pin: (sessionID: string) => Effect.Effect<void>
  readonly unpin: (sessionID: string) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/SessionDriveState") {}

export const make = (options?: SessionMapRetention.Options): Interface => {
  const snapshots = new Map<string, Snapshot>()
  const retention = SessionMapRetention.make([snapshots], options)
  return {
    load: (sessionID) => Effect.sync(() => snapshots.get(sessionID) ?? empty),
    save: (sessionID, snapshot) =>
      Effect.sync(() => {
        snapshots.set(sessionID, snapshot)
      }),
    withSession: retention.withSession,
    pin: (sessionID) => Effect.sync(() => retention.acquire(sessionID)),
    unpin: (sessionID) => Effect.sync(() => retention.release(sessionID)),
  }
}

export const layer = Layer.sync(Service, () => Service.of(make()))

export const node = makeGlobalNode({ service: Service, layer, deps: [] })
