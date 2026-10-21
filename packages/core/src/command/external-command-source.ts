export * as ExternalCommandSource from "./external-command-source"

import { Context, Effect, Layer } from "effect"
import { makeLocationNode } from "../effect/app-node"


export interface Entry {
  readonly description?: string | undefined
  readonly hints: ReadonlyArray<string>
  readonly template: Effect.Effect<string>
}

export interface Interface {
  readonly entries: () => Effect.Effect<ReadonlyMap<string, Entry>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/ExternalCommandSource") {}

const EMPTY: ReadonlyMap<string, Entry> = new Map()

export const layer = Layer.succeed(Service, Service.of({ entries: () => Effect.succeed(EMPTY) }))

export const node = makeLocationNode({ service: Service, layer, deps: [] })
