import { Catalog } from "@novaclaw/core/catalog"
import { CatalogGhosts } from "@novaclaw/core/catalog/ghosts"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Config } from "@novaclaw/core/config"
import { Database } from "@novaclaw/core/database/database"
import { LocalModelManager } from "@novaclaw/core/local-model-manager"
import { Effect, Exit } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { ProviderApi, handlerLayer } from "../handler-api"
import { ProviderNotFoundError } from "@novaclaw/protocol/errors"
import { response } from "../location"

const refreshAfterDelete = (repairs: CatalogGhosts.SweepReport) =>
  Effect.gen(function* () {
    const catalog = yield* ConfigStoreWrite.refreshDomain("catalog").pipe(Effect.exit)
    const agents = repairs.agents
      ? yield* ConfigStoreWrite.refreshDomain("agents").pipe(Effect.exit)
      : Exit.succeed(undefined)
    const devices = repairs.devices
      ? yield* ConfigStoreWrite.refreshDomain("devices").pipe(Effect.exit)
      : Exit.succeed(undefined)
    for (const exit of [catalog, agents, devices]) if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause)
  })

export const ProviderHandler = handlerLayer(
  HttpApiBuilder.group(ProviderApi, "server.provider", (handlers) =>
    Effect.gen(function* () {
      return handlers
        .handle(
          "provider.list",
          Effect.fn(function* () {
            const catalog = yield* Catalog.Service
            return yield* response(catalog.provider.available())
          }),
        )
        .handle(
          "provider.localModels",
          Effect.fn(function* () {
            const config = yield* Config.Service
            const manager = yield* LocalModelManager.Service
            return yield* manager.status(Config.latest(yield* config.entries(), "local_model_catalog"))
          }),
        )
        .handle(
          "provider.installLocalModel",
          Effect.fn(function* (ctx) {
            const config = yield* Config.Service
            const manager = yield* LocalModelManager.Service
            return yield* manager.install(
              ctx.params.profileID,
              ctx.payload.context,
              Config.latest(yield* config.entries(), "local_model_catalog"),
            )
          }),
        )
        .handle(
          "provider.stopLocalModel",
          Effect.fn(function* () {
            const manager = yield* LocalModelManager.Service
            return yield* manager.stop()
          }),
        )
        .handle(
          "provider.remove",
          Effect.fn(function* (ctx) {
            const providerID = ctx.params.providerID
            const store = yield* CatalogStore.Service
            const { db } = yield* Database.Service
            const repairs = yield* db
              .transaction(() =>
                Effect.gen(function* () {
                  yield* store.removeProvider(providerID)
                  return yield* CatalogGhosts.pruneGhosts()
                }),
              )
              .pipe(Effect.orDie)
            yield* refreshAfterDelete(repairs)
          }),
        )
        .handle(
          "provider.removeModel",
          Effect.fn(function* (ctx) {
            const providerID = ctx.params.providerID
            const modelID = ctx.query.modelID
            const store = yield* CatalogStore.Service
            const { db } = yield* Database.Service
            const outcome = yield* db
              .transaction(() =>
                Effect.gen(function* () {
                  const removed = yield* store.removeModel(providerID, modelID)
                  if (!removed) return "missing" as const
                  return yield* CatalogGhosts.pruneGhosts()
                }),
              )
              .pipe(Effect.orDie)
            if (outcome === "missing")
              return yield* new ProviderNotFoundError({
                providerID,
                message: `Model not found in provider "${providerID}": ${modelID}`,
              })
            yield* refreshAfterDelete(outcome)
          }),
        )
        .handle(
          "provider.get",
          Effect.fn(function* (ctx) {
            const catalog = yield* Catalog.Service
            const provider = yield* catalog.provider.get(ctx.params.providerID)
            if (!provider)
              return yield* new ProviderNotFoundError({
                providerID: ctx.params.providerID,
                message: `Provider not found: ${ctx.params.providerID}`,
              })
            return yield* response(Effect.succeed(provider))
          }),
        )
    }),
  ),
)
