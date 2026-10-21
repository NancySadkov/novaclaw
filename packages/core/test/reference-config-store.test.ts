import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { sql } from "drizzle-orm"
import { Effect, Logger } from "effect"
import { ConfigReference } from "@novaclaw/core/config/reference"
import { ReferenceConfigSeed } from "@novaclaw/core/reference-config-seed"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { FSUtil } from "@novaclaw/core/fs-util"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, ReferenceConfigStore.node, FSUtil.node])))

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

describe("ReferenceConfigStore", () => {
  it.effect("round-trips ordered layers, replaces on set, removes, and reports emptiness", () =>
    Effect.gen(function* () {
      const store = yield* ReferenceConfigStore.Service
      expect(yield* store.isEmpty()).toBe(true)

      const layers: ConfigReference.Entry[] = [
        "https://git.example.test/example/docs.git",
        ConfigReference.Local.make({ path: "/opt/docs", description: "local override" }),
      ]
      yield* store.setLayers("docs", layers)
      expect(yield* store.isEmpty()).toBe(false)
      expect((yield* store.references()).docs).toEqual(layers)

      yield* store.setLayers("docs", ["https://git.example.test/example/other.git"])
      expect((yield* store.references()).docs).toEqual(["https://git.example.test/example/other.git"])

      yield* store.removeReference("docs")
      expect(yield* store.isEmpty()).toBe(true)
    }),
  )

  it.effect("one malformed layers row is skipped BY NAME; every other alias still loads", () =>
    Effect.gen(function* () {
      const store = yield* ReferenceConfigStore.Service
      const { db } = yield* Database.Service
      yield* store.setLayers("healthy", ["https://git.example.test/example/docs.git"])

      yield* db
        .run(
          sql`INSERT INTO reference_config (name, layers, time_created, time_updated) VALUES ('broken', '{"nope":1}', 0, 0)`,
        )
        .pipe(Effect.orDie)

      const { value: references, warnings } = yield* withWarnings(store.references())
      expect(references.healthy).toEqual(["https://git.example.test/example/docs.git"])
      expect(references.broken).toBeUndefined()
      expect(Object.keys(references)).toEqual(["healthy"])

      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain("broken")
      expect(warnings[0]).toContain("reference_config")
      expect((yield* withWarnings(store.references())).warnings).toEqual([])
    }),
  )

  it.effect("normalizeReferenceEntry resolves local entries to absolute { path } objects", () => {
    const home = "/home/test"
    expect(ReferenceConfigSeed.normalizeReferenceEntry("/proj", home, "./docs")).toEqual(
      ConfigReference.Local.make({ path: path.resolve("/proj", "./docs") }),
    )
    expect(ReferenceConfigSeed.normalizeReferenceEntry("/proj", home, "~/notes")).toEqual(
      ConfigReference.Local.make({ path: path.join(home, "notes") }),
    )
    expect(
      ReferenceConfigSeed.normalizeReferenceEntry(
        "/proj",
        home,
        ConfigReference.Local.make({ path: "../shared", hidden: true }),
      ),
    ).toEqual(ConfigReference.Local.make({ path: path.resolve("/proj", "../shared"), hidden: true }))
    expect(ReferenceConfigSeed.normalizeReferenceEntry("/proj", home, "https://git.example.test/example/docs.git")).toBe(
      "https://git.example.test/example/docs.git",
    )
    return Effect.void
  })

  it.effect("jsonc seed imports layers once (global then project) and is idempotent", () =>
    Effect.gen(function* () {
      const store = yield* ReferenceConfigStore.Service
      const dir = yield* Effect.promise(() => tmpdir())
      yield* Effect.addFinalizer(() => Effect.promise(() => dir[Symbol.asyncDispose]()))
      const globalDir = path.join(dir.path, "global")
      const home = path.join(dir.path, "home")
      yield* Effect.promise(async () => {
        await fs.mkdir(globalDir, { recursive: true })
        await fs.writeFile(
          path.join(globalDir, "config.json"),
          JSON.stringify({ references: { docs: "https://git.example.test/example/docs.git", "bad name": "./x" } }),
        )
        await fs.writeFile(
          path.join(globalDir, "novaclaw.jsonc"),
          JSON.stringify({ references: { docs: "./local-docs" } }),
        )
      })

      yield* ReferenceConfigSeed.seedFromDirectory(globalDir, home)
      const first = yield* store.references()
      expect(first.docs).toEqual([
        "https://git.example.test/example/docs.git",
        ConfigReference.Local.make({ path: path.resolve(globalDir, "local-docs") }),
      ])
      expect(first["bad name"]).toBeUndefined()

      yield* store.setLayers("docs", ["https://git.example.test/example/edited.git"])
      yield* ReferenceConfigSeed.seedFromDirectory(globalDir, home)
      expect((yield* store.references()).docs).toEqual(["https://git.example.test/example/edited.git"])
    }),
  )
})
