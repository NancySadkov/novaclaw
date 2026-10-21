import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { ProviderV2 } from "@novaclaw/core/provider"
import { SettingsConfigMigrate } from "@novaclaw/core/settings-config-migrate"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, CatalogStore.node])))

const HOST = "legacy.test"
const URL = `http://${HOST}/v1`

describe("inline credential repair (the boot migration)", () => {
  it.effect("moves a stored inline key onto the endpoint's row, strips the layer, and is idempotent", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      yield* catalog.setLayers(ProviderV2.ID.make(HOST), [
        {
          api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: URL, settings: { apiKey: "sk-legacy" } },
          request: { headers: {}, body: { apiKey: "sk-legacy" } },
          models: {
            qwen: {
              name: "qwen",
              request: { headers: {}, body: { apiKey: "sk-legacy", temperature: 0.7 } },
            },
          },
        } as never,
      ])

      const notes = yield* SettingsConfigMigrate.migrateInlineCredentials()
      expect(notes).toHaveLength(1)
      expect(notes[0]).toContain(URL)
      expect(notes[0]).not.toContain("sk-legacy")

      const credentials = yield* catalog.getCredentials()
      expect(Object.values(credentials)).toEqual(["sk-legacy"])
      expect(Object.keys(credentials)[0]).toContain(HOST)

      const stored = JSON.stringify(yield* catalog.providers())
      expect(stored).not.toContain("sk-legacy")
      expect(stored).toContain("temperature")

      expect(yield* SettingsConfigMigrate.migrateInlineCredentials()).toEqual([])
      expect(yield* catalog.getCredentials()).toEqual(credentials)
    }),
  )

  it.effect("says nothing and writes nothing when there was never an inline key", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      yield* catalog.setLayers(ProviderV2.ID.make(HOST), [
        {
          api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: URL },
          models: { qwen: { name: "qwen" } },
        } as never,
      ])
      const before = JSON.stringify(yield* catalog.providers())

      expect(yield* SettingsConfigMigrate.migrateInlineCredentials()).toEqual([])
      expect(yield* catalog.getCredentials()).toEqual({})
      expect(JSON.stringify(yield* catalog.providers())).toBe(before)
    }),
  )

  it.effect("merges with a key the endpoint row ALREADY holds, rather than replacing the map", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      yield* catalog.setCredentials({ "http://other.test/v1": "sk-other" })
      yield* catalog.setLayers(ProviderV2.ID.make(HOST), [
        {
          api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: URL },
          request: { headers: {}, body: { apiKey: "sk-legacy" } },
        } as never,
      ])

      yield* SettingsConfigMigrate.migrateInlineCredentials()
      const credentials = yield* catalog.getCredentials()
      expect(Object.values(credentials).sort()).toEqual(["sk-legacy", "sk-other"])
    }),
  )
})
