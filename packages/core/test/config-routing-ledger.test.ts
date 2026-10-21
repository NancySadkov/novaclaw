import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Cause, Effect, Exit, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Config } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigSeed } from "@novaclaw/core/settings-config-seed"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { testEffect } from "./lib/effect"
import { stripComments } from "./lib/source-scan"


const CORE = path.resolve(import.meta.dir, "..")
const ROUTER_PATH = path.join(CORE, "src", "config-store-write.ts")


const ROUTER_SOURCE = stripComments(fs.readFileSync(ROUTER_PATH, "utf8"))

const armTable = (name: string): string =>
  ROUTER_SOURCE.match(new RegExp(`const ${name} = \\[[\\s\\S]*?\\n\\]`))?.[0] ?? ""

const LAYERED_TABLE = armTable("LAYERED_ARMS")

const LITERAL_ROUTED = [...ROUTER_SOURCE.matchAll(/consumed\.add\("([^"]+)"\)/g)].map((match) => match[1]!)

const TABLE_ROUTED = [LAYERED_TABLE].flatMap((table) =>
  [...table.matchAll(/^[ \t]*key: "([^"]+)",[ \t]*\r?$/gm)].map((match) => match[1]!),
)

const STORE_ROUTED = new Set<string>([...LITERAL_ROUTED, ...TABLE_ROUTED])

const SETTINGS_ROUTED = new Set<string>(SettingsConfigSeed.settingsKeys())

const ROUTED = new Set<string>([...SETTINGS_ROUTED, ...STORE_ROUTED])

const CONFIG_INFO_KEYS = Object.keys(Config.Info.fields)

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      AgentConfigStore.node,
      CatalogStore.node,
      CommandConfigStore.node,
      ReferenceConfigStore.node,
      SettingsConfigStore.node,
    ]),
  ),
)

const decodeInfo = Schema.decodeUnknownSync(Config.Info)

describe("the sweep", () => {
  test("actually has the router to look at", () => {
    expect(fs.existsSync(ROUTER_PATH), `${ROUTER_PATH} is gone — repoint the sweep`).toBe(true)
    expect(ROUTER_SOURCE.length).toBeGreaterThan(2_000)
    expect(CONFIG_INFO_KEYS.length).toBeGreaterThan(30)
    expect(LAYERED_TABLE, "LAYERED_ARMS is gone from the router — repoint the sweep").not.toBe("")
  })

  test("the settings half is still a loop over settingsKeys(), not a hand-written list", () => {
    expect(ROUTER_SOURCE).toContain("for (const key of SettingsConfigSeed.settingsKeys())")
    expect(ROUTER_SOURCE).toContain("consumed.add(key)")
    expect(SETTINGS_ROUTED.size).toBeGreaterThan(20)
  })

  test("the seven per-key arms are what the sweep found", () => {
    expect([...STORE_ROUTED].sort()).toEqual([
      "agents",
      "commands",
      "default_agent",
      "endpoint_credentials",
      "model",
      "models",
      "references",
    ])
  })

  test("…and the 3/4 split between the hand-written arms and the table rows is what it claims", () => {
    expect([...LITERAL_ROUTED].sort()).toEqual(["default_agent", "endpoint_credentials", "model", "models"])
    expect([...TABLE_ROUTED].sort()).toEqual(["agents", "commands", "references"])
  })

  test("the keys kept OUT of the settings store are exactly the per-key arms plus the excused", () => {
    const kept: string[] = [...SettingsConfigSeed.OWN_STORE_KEYS]
    expect(kept.sort()).toEqual([...STORE_ROUTED, ...ConfigStoreWrite.NOT_ROUTED_KEYS.keys()].sort())
  })

  test("every routed key is a real Config.Info key", () => {
    const phantom = [...ROUTED].filter((key) => !CONFIG_INFO_KEYS.includes(key)).sort()
    expect(phantom).toEqual([])
  })
})

describe("every Config.Info key routes, or is on the ledger", () => {
  test("no key is silently dropped", () => {
    const unrouted = CONFIG_INFO_KEYS.filter(
      (key) => !ROUTED.has(key) && !ConfigStoreWrite.NOT_ROUTED_KEYS.has(key),
    ).sort()
    expect(unrouted).toEqual([])
  })

  test("the ledger can only SHRINK — a routed or vanished entry must be deleted from it", () => {
    const stale: string[] = []
    for (const [key, reason] of ConfigStoreWrite.NOT_ROUTED_KEYS) {
      if (!CONFIG_INFO_KEYS.includes(key)) stale.push(`${key} (no longer a Config.Info key — drop the ledger entry)`)
      else if (ROUTED.has(key)) stale.push(`${key} (now routes into a store — drop the ledger entry)`)
      if (reason.trim().length < 40)
        stale.push(`${key} (the ledger entry has no real reason — say why the key is accepted and discarded)`)
    }
    expect(stale).toEqual([])
  })

  test("today the ledger is exactly `$schema`, and that is the whole live gap", () => {
    expect([...ConfigStoreWrite.NOT_ROUTED_KEYS.keys()]).toEqual(["$schema"])
  })
})

describe("the router refuses an unrouted key at runtime", () => {
  it.effect("faults the whole write BY NAME, and nothing it already wrote survives", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      yield* settings.set("snapshots", false)

      const patch = decodeInfo({ snapshots: true })
      ;(patch as unknown as Record<string, unknown>).future_key = { some: "value" }

      const exit = yield* ConfigStoreWrite.apply(patch).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      const message = Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "<the write SUCCEEDED>"
      expect(message).toContain("future_key")

      expect((yield* settings.all()).snapshots).toBe(false)
    }),
  )

  it.effect("`$schema` rides along without faulting and without being counted as stored", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      const consumed = yield* ConfigStoreWrite.apply(
        decodeInfo({ $schema: "https://novaclaw.app/config.json", snapshots: false }),
      )
      expect([...consumed]).toEqual(["snapshots"])
      expect((yield* settings.all()).snapshots).toBe(false)
    }),
  )

  it.effect("every hand-written arm really consumes the key the sweep read out of it", () =>
    Effect.gen(function* () {
      const consumed = yield* ConfigStoreWrite.apply(
        decodeInfo({
          models: {
            m1: { url: "http://spark.test/v1", name: "M1" },
            flat: { url: "http://127.0.0.1:8000/v1", name: "Flat" },
          },
          model: "flat",
          agents: { build: { description: "the builder" } },
          default_agent: "build",
          endpoint_credentials: { "http://127.0.0.1:8000/v1": "sk-test" },
          commands: { deploy: { template: "run it" } },
          references: { docs: { path: "/docs" } },
        }),
      )
      expect([...consumed].sort()).toEqual([...STORE_ROUTED].sort())
    }),
  )
})

describe("the guard actually bites (negative control)", () => {
  test("the predicate names the offender and stays silent on everything else", () => {
    const patch = {
      snapshots: false,
      $schema: "https://novaclaw.app/config.json",
      future_key: { some: "value" },
      never_set: undefined,
    } as unknown as Config.Info

    expect(ConfigStoreWrite.unroutedKeys(patch, new Set(["snapshots"]))).toEqual(["future_key"])
    expect(ConfigStoreWrite.unroutedKeys(patch, new Set(["snapshots", "future_key"]))).toEqual([])
    expect(ConfigStoreWrite.unroutedKeys(patch, new Set(["snapshots", "future_key"]))).not.toContain("never_set")
    expect(ConfigStoreWrite.unroutedKeys(decodeInfo({ $schema: "x" }), new Set())).toEqual([])
  })

  test("removing the ledger would make `$schema` an offender — the excuse is doing work", () => {
    const bare = (patch: Config.Info, consumed: ReadonlySet<string>) => {
      const values = patch as unknown as Record<string, unknown>
      return Object.keys(values).filter((key) => values[key] !== undefined && !consumed.has(key))
    }
    expect(bare(decodeInfo({ $schema: "x" }), new Set())).toEqual(["$schema"])
  })
})
