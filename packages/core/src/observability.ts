export * as Observability from "./observability"

import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { LayerNode } from "./effect/layer-node"
import { Layer, Logger, References } from "effect"
import { Logging } from "./observability/logging"

const logs = Logger.layer(Logging.loggers(), {
  mergeWithExisting: false,
}).pipe(
  Layer.provide(NodeFileSystem.layer),
  Layer.merge(Layer.succeed(References.MinimumLogLevel, Logging.minimumLogLevel())),
)

const usage = Layer.effectDiscard(Logging.reportUsage()).pipe(Layer.provide(logs))

export const layer = Layer.merge(logs, usage)

export const node = LayerNode.make({ name: "observability", layer, deps: [] })
