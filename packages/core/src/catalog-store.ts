export * as CatalogStore from "./catalog-store"

import { Context, Effect, Layer, Schema } from "effect"
import { ConfigStoreFactory } from "./config-store-factory"
import { Database } from "./database/database"
import { makeGlobalNode } from "./effect/app-node"
import { CatalogProviderTable, CatalogSettingTable } from "./catalog/sql"
import { ConfigProvider } from "./config/provider"
import { ModelPrune } from "./catalog/model-prune"
import type { ProviderV2 } from "./provider"

const DEFAULT_MODEL_KEY = "default_model"
const ENDPOINT_CREDENTIALS_KEY = "endpoint_credentials"

export interface Interface {
  readonly providers: () => Effect.Effect<Record<string, ConfigProvider.Info[]>>
  readonly setLayers: (id: ProviderV2.ID, layers: ConfigProvider.Info[]) => Effect.Effect<void>
  readonly removeProvider: (id: ProviderV2.ID) => Effect.Effect<void>
  readonly removeModel: (id: ProviderV2.ID, modelID: string) => Effect.Effect<boolean>
  readonly getDefault: () => Effect.Effect<string | undefined>
  readonly setDefault: (ref: string) => Effect.Effect<void>
  readonly getCredentials: () => Effect.Effect<Record<string, string>>
  readonly setCredentials: (credentials: Record<string, string>) => Effect.Effect<void>
  readonly clearDefault: () => Effect.Effect<void>
  readonly setDefaultIfEmpty: (ref: string) => Effect.Effect<void>
  readonly isEmpty: () => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CatalogStore") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const providers = ConfigStoreFactory.makeLayeredStore<ConfigProvider.Info>({
      db,
      table: CatalogProviderTable,
      keyColumn: CatalogProviderTable.id,
      keyName: "id",
      decode: Schema.decodeUnknownExit(Schema.Array(ConfigProvider.Info)),
      report: { kind: "provider", table: "catalog_provider" },
    })
    const settings = ConfigStoreFactory.makeKeyValueStore<string>({
      db,
      table: CatalogSettingTable,
      keyColumn: CatalogSettingTable.key,
    })
    const credentialRows = ConfigStoreFactory.makeKeyValueStore<Record<string, string>>({
      db,
      table: CatalogSettingTable,
      keyColumn: CatalogSettingTable.key,
    })

    return Service.of({
      providers: Effect.fn("CatalogStore.providers")(function* () {
        return yield* providers.all()
      }),
      setLayers: Effect.fn("CatalogStore.setLayers")(function* (id, layers) {
        yield* providers.setLayers(id, layers)
      }),
      removeProvider: Effect.fn("CatalogStore.removeProvider")(function* (id) {
        yield* providers.remove(id)
      }),
      removeModel: Effect.fn("CatalogStore.removeModel")(function* (id, modelID) {
        const all = yield* providers.all()
        const layers = all[id]
        if (layers === undefined) return false
        const next = ModelPrune.stripModel(layers, modelID)
        if (next === undefined) return false
        yield* providers.setLayers(id, next)
        return true
      }),
      getDefault: Effect.fn("CatalogStore.getDefault")(function* () {
        return yield* settings.get(DEFAULT_MODEL_KEY)
      }),
      setDefault: Effect.fn("CatalogStore.setDefault")(function* (ref) {
        yield* settings.set(DEFAULT_MODEL_KEY, ref)
      }),
      getCredentials: Effect.fn("CatalogStore.getCredentials")(function* () {
        return (yield* credentialRows.get(ENDPOINT_CREDENTIALS_KEY)) ?? {}
      }),
      setCredentials: Effect.fn("CatalogStore.setCredentials")(function* (credentials) {
        yield* credentialRows.set(ENDPOINT_CREDENTIALS_KEY, credentials)
      }),
      clearDefault: Effect.fn("CatalogStore.clearDefault")(function* () {
        yield* settings.remove(DEFAULT_MODEL_KEY)
      }),
      setDefaultIfEmpty: Effect.fn("CatalogStore.setDefaultIfEmpty")(function* (ref) {
        yield* settings.setIfAbsent(DEFAULT_MODEL_KEY, ref)
      }),
      isEmpty: Effect.fn("CatalogStore.isEmpty")(function* () {
        return yield* providers.isEmpty()
      }),
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Database.defaultLayer))

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
