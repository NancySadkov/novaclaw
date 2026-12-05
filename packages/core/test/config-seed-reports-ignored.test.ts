import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect, Logger } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { ConfigSeedStartup } from "@novaclaw/core/config-seed-startup"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { FSUtil } from "@novaclaw/core/fs-util"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      CatalogStore.node,
      AgentConfigStore.node,
      CommandConfigStore.node,
      ReferenceConfigStore.node,
      SettingsConfigStore.node,
      FSUtil.node,
    ]),
  ),
)

const collectInfo = () => {
  const records: unknown[][] = []
  const collector = Logger.make((options: Logger.Options<unknown>) => {
    if (options.logLevel !== "Info") return
    records.push(Array.isArray(options.message) ? [...options.message] : [options.message])
  })
  return { records, layer: Logger.layer([collector]) }
}

const linesOf = (records: unknown[][]) => records.map((record) => JSON.stringify(record))

const configDirWith = (root: string) =>
  Effect.promise(async () => {
    const configDir = path.join(root, "config")
    await fs.mkdir(configDir, { recursive: true })
    await fs.writeFile(
      path.join(configDir, "novaclaw.jsonc"),
      JSON.stringify({
        folder_bookmarks: ["authored"],
        agent: { scribe: { description: "authored agent", mode: "subagent" } },
      }),
    )
    return configDir
  })

describe("a config file that did not apply says so", () => {
  it.effect("🔴 a SECOND seed pass over a populated instance reports the file it ignored", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const configDir = yield* configDirWith(dir.path)

      yield* ConfigSeedStartup.seedAll(configDir, dir.path)

      const info = collectInfo()
      yield* ConfigSeedStartup.seedAll(configDir, dir.path).pipe(Effect.provide(info.layer))

      const lines = linesOf(info.records).filter((line) => line.includes("config.seed.ignored"))
      expect(lines.length, `no ignored-source report among:\n${linesOf(info.records).join("\n")}`).toBeGreaterThan(0)
      expect(lines.join("\n")).toContain("novaclaw.jsonc")
      expect(lines.join("\n")).toContain("settings")
    }),
  )

  it.effect("NEGATIVE CONTROL: the FIRST pass applies the file, so it reports nothing", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const configDir = yield* configDirWith(dir.path)

      const info = collectInfo()
      yield* ConfigSeedStartup.seedAll(configDir, dir.path).pipe(Effect.provide(info.layer))

      expect(linesOf(info.records).filter((line) => line.includes("config.seed.ignored"))).toEqual([])
      const settings = yield* (yield* SettingsConfigStore.Service).all()
      expect(settings.folder_bookmarks).toEqual(["authored"])
    }),
  )

  it.effect("NEGATIVE CONTROL: a populated instance with NO config file reports nothing", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const configDir = yield* configDirWith(dir.path)
      yield* ConfigSeedStartup.seedAll(configDir, dir.path)

      yield* Effect.promise(() => fs.rm(path.join(configDir, "novaclaw.jsonc")))
      const info = collectInfo()
      yield* ConfigSeedStartup.seedAll(configDir, dir.path).pipe(Effect.provide(info.layer))

      expect(linesOf(info.records).filter((line) => line.includes("config.seed.ignored"))).toEqual([])
    }),
  )
})
