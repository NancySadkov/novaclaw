import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Format } from "../format"
import * as Vcs from "./vcs"
import { InstanceState } from "@/effect/instance-state"
import { Effect, Layer } from "effect"
import { Config } from "@/config/config"
import { Service } from "./bootstrap-service"
import { Log } from "@novaclaw/schema/log"

export { Service } from "./bootstrap-service"
export type { Interface } from "./bootstrap-service"

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const format = yield* Format.Service
    const vcs = yield* Vcs.Service

    const run = Effect.gen(function* () {
      const ctx = yield* InstanceState.context
      yield* Log.event("instance.bootstrap.start", { directory: ctx.directory })
      yield* config.get()
      yield* Effect.forEach(
        [format, vcs],
        (s) =>
          s
            .init()
            .pipe(
              Effect.catchCause((cause) =>
                Log.event("instance.bootstrap.service.failed", { "instance.cause": Log.fault(cause) }),
              ),
            ),
        { concurrency: "unbounded", discard: true },
      ).pipe(Effect.withSpan("InstanceBootstrap.init"))
    }).pipe(Effect.withSpan("InstanceBootstrap"))

    return Service.of({ run })
  }),
)

export const defaultLayer: Layer.Layer<Service> = layer.pipe(
  Layer.provide([Config.defaultLayer, Format.defaultLayer, Vcs.defaultLayer]),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [Config.node, Format.node, Vcs.node],
})

export * as InstanceBootstrap from "./bootstrap"
