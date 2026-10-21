import { describe, expect } from "bun:test"
import { ConfigProvider, Effect, Exit, Layer, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { Catalog } from "@novaclaw/core/catalog"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Config } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Integration } from "@novaclaw/core/integration"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { PluginV2 } from "@novaclaw/core/plugin"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { Database } from "../src/database/database"
import { EventV2 } from "../src/event"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"


const flagsLayer = ConfigProvider.layer(
  ConfigProvider.fromUnknown({ NOVACLAW_EXPERIMENTAL_DISABLE_FILEWATCHER: "true" }),
)

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      SettingsConfigStore.node,
      CatalogStore.node,
      AgentConfigStore.node,
      CommandConfigStore.node,
      ReferenceConfigStore.node,
      LocationServiceMap.node,
    ]),
  ).pipe(Layer.provide(flagsLayer)),
)

const decodeInfo = Schema.decodeUnknownSync(Config.Info)



const withLocation = <A, E, R>(body: (location: Location.Ref) => Effect.Effect<A, E, R>) =>
  Effect.acquireRelease(
    Effect.promise(() => tmpdir()),
    (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
  ).pipe(Effect.flatMap((dir) => body(Location.Ref.make({ directory: AbsolutePath.make(dir.path) }))))

describe("a models write re-materialises the catalog", () => {
  it.live("an edited ENDPOINT is live on the same Catalog instance — no layer rebuild", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const plugins = yield* PluginV2.Service
          yield* plugins.ready

          const catalog = yield* Catalog.Service
          const integrations = yield* Integration.Service
          const probe = ModelV2.ID.make("b7-probe")
          const before = ProviderV2.ID.make("before.test")
          const after = ProviderV2.ID.make("after.test")
          expect(yield* catalog.provider.get(before)).toBeUndefined()

          const dispatchedBefore = ConfigStoreWrite.reloadsDispatched("catalog")
          expect(ConfigStoreWrite.registeredReloads("catalog")).toBeGreaterThan(0)

          const started = performance.now()
          yield* ConfigStoreWrite.apply(
            decodeInfo({ models: { "b7-probe": { url: "https://before.test/v1", name: "Probe" } } }),
          )
          const elapsed = performance.now() - started
          expect((yield* catalog.model.get(before, probe))?.api.url).toBe("https://before.test/v1")

          yield* ConfigStoreWrite.apply(decodeInfo({ models: { "b7-probe": { url: "https://after.test/v1" } } }))
          expect((yield* catalog.model.get(after, probe))?.api.url).toBe("https://after.test/v1")
          expect(yield* catalog.model.get(before, probe)).toBeUndefined()

          yield* ConfigStoreWrite.apply(
            decodeInfo({ models: { "b7-probe": { url: "https://after.test/v1", env: ["B7_PROBE_KEY"] } } }),
          )
          expect((yield* integrations.list()).map((entry) => String(entry.id))).toContain("after.test")

          expect(ConfigStoreWrite.reloadsDispatched("catalog") - dispatchedBefore).toBe(3)

          console.log(`[measure] config write + catalog re-materialise: ${elapsed.toFixed(1)} ms`)
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )

  it.live("a learned MODEL channel is live on the same Catalog instance — the runner follows it", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const plugins = yield* PluginV2.Service
          yield* plugins.ready
          const catalog = yield* Catalog.Service
          const host = ProviderV2.ID.make("learn.test")
          const muse = ModelV2.ID.make("muse")
          const packageOf = (model: ModelV2.Info | undefined) =>
            model?.api.type === "aisdk" ? model.api.package : undefined

          yield* ConfigStoreWrite.apply(
            decodeInfo({ models: { muse: { url: "https://learn.test/v1", name: "Muse" } } }),
          )
          expect(packageOf(yield* catalog.model.get(host, muse))).toBe("@ai-sdk/openai-compatible")

          yield* ConfigStoreWrite.apply(
            decodeInfo({ models: { muse: { api: { id: muse, type: "aisdk", package: "@ai-sdk/openai" } } } }),
          )
          expect(packageOf(yield* catalog.model.get(host, muse))).toBe("@ai-sdk/openai")
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )
})

describe("a direct store DELETE re-materialises the catalog too", () => {
  it.live("removing one model drops it from the live catalog, and leaves its siblings", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const plugins = yield* PluginV2.Service
          yield* plugins.ready
          const catalog = yield* Catalog.Service
          const store = yield* CatalogStore.Service

          yield* ConfigStoreWrite.apply(
            decodeInfo({
              models: {
                keep: { name: "Keep", url: "https://delete.test/v1" },
                drop: { name: "Drop", url: "https://delete.test/v1" },
              },
            }),
          )
          const host = ProviderV2.ID.make("delete.test")
          const has = (id: string) =>
            catalog.model.get(host, ModelV2.ID.make(id)).pipe(Effect.map((model) => model !== undefined))
          expect(yield* has("keep")).toBe(true)
          expect(yield* has("drop")).toBe(true)

          const before = ConfigStoreWrite.reloadsDispatched("catalog")
          expect(yield* store.removeModel(host, "drop")).toBe(true)

          yield* ConfigStoreWrite.refreshDomain("catalog")

          expect(yield* has("drop")).toBe(false)
          expect(yield* has("keep")).toBe(true)
          expect(ConfigStoreWrite.reloadsDispatched("catalog") - before).toBe(1)
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )

  it.live("a flat-written model serves under its host provider id and deletes through the same route", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const plugins = yield* PluginV2.Service
          yield* plugins.ready
          const catalog = yield* Catalog.Service
          const store = yield* CatalogStore.Service

          yield* ConfigStoreWrite.apply(
            decodeInfo({
              model: "flatdrop",
              models: {
                flatdrop: { name: "Flat Drop", url: "https://flatdrop.test/v1" },
                flatkeep: { name: "Flat Keep", url: "https://flatdrop.test/v1" },
              },
            }),
          )
          const flatID = ProviderV2.ID.make("flatdrop.test")
          const has = (id: string) =>
            catalog.model.get(flatID, ModelV2.ID.make(id)).pipe(Effect.map((model) => model !== undefined))
          expect(yield* has("flatdrop")).toBe(true)
          expect(yield* has("flatkeep")).toBe(true)

          expect(yield* store.removeModel(flatID, "flatdrop")).toBe(true)
          yield* ConfigStoreWrite.refreshDomain("catalog")

          expect(yield* has("flatdrop")).toBe(false)
          expect(yield* has("flatkeep")).toBe(true)
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )

  it.live("removing a whole endpoint row drops it from the live catalog", () =>
    Effect.scoped(
      withLocation((location) =>
        Effect.gen(function* () {
          const plugins = yield* PluginV2.Service
          yield* plugins.ready
          const catalog = yield* Catalog.Service
          const store = yield* CatalogStore.Service
          const host = ProviderV2.ID.make("gone.test")

          yield* ConfigStoreWrite.apply(
            decodeInfo({ models: { probe: { name: "Probe", url: "https://gone.test/v1" } } }),
          )
          expect(yield* catalog.provider.get(host)).toBeDefined()

          yield* store.removeProvider(host)
          yield* ConfigStoreWrite.refreshDomain("catalog")
          expect(yield* catalog.provider.get(host)).toBeUndefined()
        }).pipe(Effect.provide(LocationServiceMap.Service.get(location))),
      ),
    ),
  )

  it.effect("refreshDomain is the SAME registry as the config path, not a second mechanism", () => {
    return Effect.gen(function* () {
      const seen: string[] = []
      yield* ConfigStoreWrite.registerReload("catalog", () =>
        Effect.sync(() => {
          seen.push("catalog")
        }),
      )
      yield* ConfigStoreWrite.refreshDomain("catalog")
      expect(seen).toEqual(["catalog"])
    })
  })
})

describe("a config write takes a DECODED Config.Info", () => {
  it.effect("🔴 a RAW literal is refused, so a probe cannot ship a 500 through apply", () =>
    Effect.gen(function* () {
      const exit = yield* ConfigStoreWrite.apply({ models: { probe: { url: "https://raw.test/v1" } } } as never).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
    }),
  )
})

describe("the catalog reload is per-key, like every other domain", () => {
  it.effect("an unrelated config key re-materialises the catalog exactly zero times", () =>
    Effect.gen(function* () {
      const seen: string[] = []
      yield* ConfigStoreWrite.registerReload("catalog", () =>
        Effect.sync(() => {
          seen.push("catalog")
        }),
      )

      yield* ConfigStoreWrite.apply(decodeInfo({ snapshots: false }))
      expect(seen).toEqual([])

      yield* ConfigStoreWrite.apply(decodeInfo({ models: { "b7-flat": { url: "https://flat.test/v1" } } }))
      expect(seen).toEqual(["catalog"])

      yield* ConfigStoreWrite.apply(decodeInfo({ model: "flat.test/b7-flat" }))
      expect(seen).toEqual(["catalog", "catalog"])
    }),
  )

  it.effect("`catalog` is a declared reload domain, not a string that happens to work", () =>
    Effect.sync(() => {
      expect(ConfigStoreWrite.RELOAD_DOMAINS).toContain("catalog")
    }),
  )
})
