export * as ResourcePressureContext from "./resource-pressure-context"

import { Context, Effect, Layer } from "effect"
import { makeGlobalNode } from "./effect/app-node"

export interface Interface {
  readonly inspect: () => Effect.Effect<ReadonlyArray<string>>
  readonly capacity: () => Effect.Effect<CommitCapacity | undefined>
  readonly level: () => Effect.Effect<"ok" | "warning" | "floor" | "unknown">
}

export interface CommitCapacity {
  readonly limitBytes: number
  readonly usedBytes: number
  readonly floorUsedFraction: number
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/ResourcePressureContext") {}

export const unavailable = ["Resource headroom is unavailable in this runtime."] as const

export const layer = Layer.succeed(
  Service,
  Service.of({
    inspect: () => Effect.succeed(unavailable),
    capacity: () => Effect.succeed(undefined),
    level: () => Effect.succeed("unknown"),
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [] })
