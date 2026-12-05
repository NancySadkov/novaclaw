import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { CatalogSeed } from "@novaclaw/core/catalog-seed"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { FSUtil } from "@novaclaw/core/fs-util"
import { NovaHealth } from "@novaclaw/core/nova-health"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, FSUtil.node])))

const withConfig = (root: string, name: string, body: string) =>
  Effect.promise(async () => {
    const dir = path.join(root, "config")
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, name), body)
    return dir
  })

describe("an unreadable config document surfaces", () => {
  it.effect("🔴 malformed JSON is reported with the FILE and the REASON", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const configDir = yield* withConfig(dir.path, "novaclaw.jsonc", "{ this is not json")

      const unreadable = yield* CatalogSeed.unreadableDocuments(configDir)
      expect(unreadable.length).toBe(1)
      expect(unreadable[0]!.path).toContain("novaclaw.jsonc")
      expect(unreadable[0]!.notice).toContain("not valid JSON")

      const signal = NovaHealth.fromConfigDocument({ unreadable })
      expect(signal.status).toBe("problem")
      expect(signal.detail).toContain("novaclaw.jsonc")
      expect(signal.detail).toContain("not valid JSON")
      expect(signal.action).toBeDefined()
    }),
  )

  it.effect("a document that is valid JSON but the wrong SHAPE is reported differently", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const configDir = yield* withConfig(dir.path, "novaclaw.jsonc", JSON.stringify({ models: "nope" }))

      const unreadable = yield* CatalogSeed.unreadableDocuments(configDir)
      expect(unreadable.length).toBe(1)
      expect(unreadable[0]!.notice).toContain("did not match the config schema")
    }),
  )

  it.effect("NEGATIVE CONTROL: a readable document reports nothing, and an absent one reports nothing", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const configDir = yield* withConfig(dir.path, "novaclaw.jsonc", JSON.stringify({ folder_bookmarks: ["fine"] }))

      expect(yield* CatalogSeed.unreadableDocuments(configDir)).toEqual([])
      expect(NovaHealth.fromConfigDocument({ unreadable: [] }).status).toBe("ok")

      const empty = path.join(dir.path, "empty-config")
      yield* Effect.promise(() => fs.mkdir(empty, { recursive: true }))
      expect(yield* CatalogSeed.unreadableDocuments(empty)).toEqual([])
    }),
  )

  it.effect("🔴 FIXING the file clears the row — which is why this is re-derived, not remembered", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const configDir = yield* withConfig(dir.path, "novaclaw.jsonc", "{ broken")
      expect((yield* CatalogSeed.unreadableDocuments(configDir)).length).toBe(1)

      yield* Effect.promise(() =>
        fs.writeFile(path.join(configDir, "novaclaw.jsonc"), JSON.stringify({ folder_bookmarks: ["fixed"] })),
      )
      expect(yield* CatalogSeed.unreadableDocuments(configDir)).toEqual([])
    }),
  )
})
