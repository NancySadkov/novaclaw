import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { CatalogSeed } from "@novaclaw/core/catalog-seed"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { SettingsConfigSeed } from "@novaclaw/core/settings-config-seed"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { FSUtil } from "@novaclaw/core/fs-util"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Database.node, SettingsConfigStore.node, CatalogStore.node, FSUtil.node])),
)

describe("config seeding ignores the launch directory", () => {
  it.effect("a novaclaw.jsonc in the cwd contributes NOTHING to the settings store", () =>
    Effect.gen(function* () {
      const store = yield* SettingsConfigStore.Service
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const configDir = path.join(dir.path, "config")
      const cwdDir = path.join(dir.path, "some-checkout")
      yield* Effect.promise(async () => {
        await fs.mkdir(configDir, { recursive: true })
        await fs.mkdir(cwdDir, { recursive: true })
        await fs.writeFile(path.join(configDir, "novaclaw.jsonc"), JSON.stringify({ folder_bookmarks: ["from-config-dir"] }))
        await fs.writeFile(
          path.join(cwdDir, "novaclaw.jsonc"),
          JSON.stringify({ folder_bookmarks: ["from-cwd"], snapshots: false }),
        )
      })

      const previous = process.cwd()
      try {
        process.chdir(cwdDir)
        yield* SettingsConfigSeed.seedFromDirectory(configDir)
      } finally {
        process.chdir(previous)
      }

      const all = yield* store.all()
      expect(all.folder_bookmarks).toEqual(["from-config-dir"])
      expect(all.shell).toBeUndefined()
    }),
  )

  it.effect("a provider declared only in the cwd never enters the catalog", () =>
    Effect.gen(function* () {
      const store = yield* CatalogStore.Service
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const configDir = path.join(dir.path, "config")
      const cwdDir = path.join(dir.path, "some-checkout")
      yield* Effect.promise(async () => {
        await fs.mkdir(configDir, { recursive: true })
        await fs.mkdir(cwdDir, { recursive: true })
        await fs.writeFile(
          path.join(configDir, "novaclaw.jsonc"),
          JSON.stringify({ models: { "from-config-dir": { url: "http://127.0.0.1:1/v1" } } }),
        )
        await fs.writeFile(
          path.join(cwdDir, "novaclaw.jsonc"),
          JSON.stringify({ models: { "from-cwd": { url: "http://127.0.0.1:2/v1" } } }),
        )
      })

      const previous = process.cwd()
      try {
        process.chdir(cwdDir)
        yield* CatalogSeed.seedFromDirectory(configDir)
      } finally {
        process.chdir(previous)
      }

      const endpoints = yield* store.providers()
      expect(Object.keys(endpoints)).toContain("127.0.0.1:1")
      expect(Object.keys(endpoints)).not.toContain("127.0.0.1:2")
    }),
  )
})
