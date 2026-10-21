export * as ExternalToolSource from "./external-tool-source"

import { Context, Effect, Layer } from "effect"
import { Tool } from "./tool"
import { makeLocationNode } from "../effect/app-node"


export interface Entry {
  readonly identity: object
  readonly tool: Tool.AnyTool
}

export interface Interface {
  readonly entries: () => Effect.Effect<ReadonlyMap<string, Entry>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/ExternalToolSource") {}

const EMPTY: ReadonlyMap<string, Entry> = new Map()

export const layer = Layer.succeed(Service, Service.of({ entries: () => Effect.succeed(EMPTY) }))

export const node = makeLocationNode({ service: Service, layer, deps: [] })
