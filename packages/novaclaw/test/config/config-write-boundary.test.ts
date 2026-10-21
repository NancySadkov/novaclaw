import { expect, describe } from "bun:test"
import { Effect, Layer } from "effect"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { Config } from "@/config/config"
import { FSUtil } from "@novaclaw/core/fs-util"
import { EffectFlock } from "@novaclaw/core/util/effect-flock"
import { CrossSpawnSpawner } from "@novaclaw/core/cross-spawn-spawner"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { tmpdirScoped, provideInstanceEffect, testInstanceStoreLayer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { NpmTest } from "../fake/npm"

const infra = CrossSpawnSpawner.defaultLayer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
)

const layer = Config.layer.pipe(
  Layer.provide(EffectFlock.defaultLayer),
  Layer.provideMerge(infra),
  Layer.provide(NpmTest.noop),
  Layer.provideMerge(FSUtil.defaultLayer),
  Layer.provide(AgentConfigStore.defaultLayer),
  Layer.provide(CatalogStore.defaultLayer),
  Layer.provide(CommandConfigStore.defaultLayer),
  Layer.provide(ReferenceConfigStore.defaultLayer),
  Layer.provide(SettingsConfigStore.defaultLayer),
)

const it = testEffect(layer)

function withProcessEnv<A, E, R>(key: string, value: string, effect: Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env[key]
      process.env[key] = value
      return previous
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env[key]
        else process.env[key] = previous
      }),
  )
}

function ancestorsWithinTemp(start: string) {
  const temp = path.resolve(os.tmpdir())
  const result: string[] = []
  let current = path.resolve(start)
  while (FSUtil.contains(temp, current)) {
    result.push(current)
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return result
}

const OUR_GITIGNORE = ["node_modules", "package.json", "package-lock.json", "bun.lock", ".gitignore"].join("\n")

const listing = (dir: string) =>
  Effect.promise(() =>
    fs.readdir(dir).then(
      (entries) => entries.sort(),
      () => ["<absent>"],
    ),
  )

describe("config loading writes only where principle 11 allows", () => {
  it.effect("a managed config file is READ and never modified", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const managedDir = path.join(dir, "managed")
      const file = path.join(managedDir, "novaclaw.json")
      const bytes = JSON.stringify({ model: "managed/model" })
      yield* FSUtil.use.writeWithDirs(file, bytes)
      const before = yield* Effect.promise(() => fs.stat(file))

      const config = yield* withProcessEnv(
        "NOVACLAW_TEST_MANAGED_CONFIG_DIR",
        managedDir,
        Config.use.get().pipe(provideInstanceEffect(dir)),
      )

      expect(config.model).toBe("managed/model")
      expect(config.$schema).toBe("https://novaclaw.app/config.json")

      expect(yield* FSUtil.use.readFileString(file)).toBe(bytes)
      const after = yield* Effect.promise(() => fs.stat(file))
      expect(after.mtimeMs).toBe(before.mtimeMs)
      expect(after.size).toBe(before.size)
    }).pipe(Effect.provide(testInstanceStoreLayer), Effect.provide(CrossSpawnSpawner.defaultLayer)),
  )

  it.effect("a .novaclaw ABOVE the session folder gets no file of ours", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped()
      const outside = path.join(root, "outside")
      const session = path.join(outside, "project")
      yield* FSUtil.use.ensureDir(path.join(outside, ".novaclaw"))
      yield* FSUtil.use.ensureDir(path.join(session, ".novaclaw"))

      const owned = [root, outside, path.join(outside, ".novaclaw")]
      const before = yield* Effect.forEach(owned, listing)

      yield* Config.use.get().pipe(provideInstanceEffect(session))

      expect(yield* FSUtil.use.readFileStringSafe(path.join(session, ".novaclaw", ".gitignore"))).toBe(OUR_GITIGNORE)

      expect(yield* Effect.forEach(owned, listing)).toEqual(before)

      for (const ancestor of ancestorsWithinTemp(outside)) {
        for (const candidate of [path.join(ancestor, ".gitignore"), path.join(ancestor, ".novaclaw", ".gitignore")]) {
          expect(yield* FSUtil.use.readFileStringSafe(candidate), candidate).not.toBe(OUR_GITIGNORE)
        }
      }
    }).pipe(Effect.provide(testInstanceStoreLayer), Effect.provide(CrossSpawnSpawner.defaultLayer)),
  )
})
