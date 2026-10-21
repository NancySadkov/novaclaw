export * as ExternalDriverSource from "./external-driver-source"

import { Context, Effect, Layer } from "effect"
import { makeGlobalNode } from "../effect/app-node"
import type { Driver } from "./driver"


export interface Interface {
  readonly drivers: () => Effect.Effect<ReadonlyArray<Driver>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/ExternalDriverSource") {}

const EMPTY: ReadonlyArray<Driver> = []

export const layer = Layer.succeed(Service, Service.of({ drivers: () => Effect.succeed(EMPTY) }))

export const node = makeGlobalNode({ service: Service, layer, deps: [] })
