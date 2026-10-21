import { describe, expect } from "bun:test"
import { sql } from "drizzle-orm"
import { Effect, Logger } from "effect"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { ProviderV2 } from "@novaclaw/core/provider"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, CatalogStore.node])))

const withWarnings = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const warnings: string[] = []
    const collector = Logger.make((options: Logger.Options<unknown>) => {
      if (options.logLevel !== "Warn") return
      const parts = Array.isArray(options.message) ? options.message : [options.message]
      warnings.push(parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" "))
    })
    return effect.pipe(
      Effect.provide(Logger.layer([collector])),
      Effect.map((value) => ({ value, warnings })),
    )
  })

describe("CatalogStore remove + clearDefault", () => {
  it.effect("removeProvider deletes the row; clearDefault removes the ref for re-seeding", () =>
    Effect.gen(function* () {
      const store = yield* CatalogStore.Service
      const id = ProviderV2.ID.make("scratch")
      yield* store.setLayers(id, [{ name: "Scratch" }])
      expect(Object.keys(yield* store.providers())).toContain("scratch")

      yield* store.setDefault("scratch/some-model")
      yield* store.removeProvider(id)
      expect(Object.keys(yield* store.providers())).not.toContain("scratch")

      const dangling = yield* store.getDefault()
      expect(dangling).toBe("scratch/some-model")
      yield* store.clearDefault()
      expect(yield* store.getDefault()).toBeUndefined()

      yield* store.setDefaultIfEmpty("dgx/qwen")
      expect(yield* store.getDefault()).toBe("dgx/qwen")
    }),
  )

  it.effect("one malformed layers row is skipped BY NAME; every other provider still loads", () =>
    Effect.gen(function* () {
      const store = yield* CatalogStore.Service
      const { db } = yield* Database.Service
      yield* store.setLayers(ProviderV2.ID.make("healthy"), [{ name: "Healthy" }])

      yield* db
        .run(
          sql`INSERT INTO catalog_provider (id, layers, time_created, time_updated) VALUES ('broken', '"nope"', 0, 0)`,
        )
        .pipe(Effect.orDie)

      const { value: providers, warnings } = yield* withWarnings(store.providers())
      expect(Object.keys(providers)).toEqual(["healthy"])
      expect(providers.broken).toBeUndefined()
      expect(providers.healthy).toEqual([{ name: "Healthy" }])
      expect(yield* store.isEmpty()).toBe(false)

      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain("broken")
      expect(warnings[0]).toContain("catalog_provider")
      expect((yield* withWarnings(store.providers())).warnings).toEqual([])
    }),
  )
})
