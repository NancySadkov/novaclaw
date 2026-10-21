export * as ReferenceConfigStore from "./reference-config-store"

import { Context, Effect, Layer, Schema } from "effect"
import { ConfigStoreFactory } from "./config-store-factory"
import { Database } from "./database/database"
import { makeGlobalNode } from "./effect/app-node"
import { ReferenceConfigTable } from "./reference-config/sql"
import { ConfigReference } from "./config/reference"

export interface Interface {
  readonly references: () => Effect.Effect<Record<string, ConfigReference.Entry[]>>
  readonly setLayers: (name: string, layers: ConfigReference.Entry[]) => Effect.Effect<void>
  readonly removeReference: (name: string) => Effect.Effect<void>
  readonly isEmpty: () => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/ReferenceConfigStore") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const references = ConfigStoreFactory.makeLayeredStore<ConfigReference.Entry>({
      db,
      table: ReferenceConfigTable,
      keyColumn: ReferenceConfigTable.name,
      keyName: "name",
      decode: Schema.decodeUnknownExit(Schema.Array(ConfigReference.Entry)),
      report: { kind: "reference alias", table: "reference_config" },
    })

    return Service.of({
      references: Effect.fn("ReferenceConfigStore.references")(function* () {
        return yield* references.all()
      }),
      setLayers: Effect.fn("ReferenceConfigStore.setLayers")(function* (name, layers) {
        yield* references.setLayers(name, layers)
      }),
      removeReference: Effect.fn("ReferenceConfigStore.removeReference")(function* (name) {
        yield* references.remove(name)
      }),
      isEmpty: Effect.fn("ReferenceConfigStore.isEmpty")(function* () {
        return yield* references.isEmpty()
      }),
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Database.defaultLayer))

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
