import { describe, expect } from "bun:test"
import { Effect, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { CommunityDht } from "@novaclaw/core/community/dht"
import { peers, scripted } from "./fixture/dht-sidecar"
import { Config } from "@novaclaw/core/config"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { ConfigProvider } from "@novaclaw/core/config/provider"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { ProviderV2 } from "@novaclaw/core/provider"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { testEffect } from "./lib/effect"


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
const decodeProvider = Schema.decodeUnknownSync(ConfigProvider.Info)

const MCP_TWO = {
  servers: {
    filesystem: { type: "local", command: ["npx", "mcp-filesystem"] },
    weather: { type: "remote", url: "https://example.invalid/mcp" },
  },
}

const refusalOf = (paths: readonly (readonly string[])[]) =>
  Effect.gen(function* () {
    const refused = yield* Effect.flip(ConfigStoreWrite.remove(paths))
    expect(refused.refusals.length, "the failure must name every offending path").toBeGreaterThan(0)
    return refused
  })

describe("ConfigStoreWrite.remove — the two 🔴 defects", () => {
  it.effect("🔴 removes ONE mcp.servers entry and leaves its sibling", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      yield* settings.set("mcp", MCP_TWO)

      const report = yield* ConfigStoreWrite.remove([["mcp", "servers", "weather"]])
      expect(report.removed).toEqual([["mcp", "servers", "weather"]])

      const after = (yield* settings.all()).mcp as { servers: Record<string, unknown> }
      expect(Object.keys(after.servers)).toEqual(["filesystem"])
    }),
  )

  it.effect("🔴 removes ONE model and keeps its endpoint and its siblings", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const url = "http://spark-0693.local:8010/v1"
      yield* ConfigStoreWrite.apply(
        decodeInfo({
          models: {
            "holo3.1": { name: "Holo 3.1", url },
            "holo3.0": { name: "Holo 3.0", url },
          },
        }),
      )

      yield* ConfigStoreWrite.remove([["models", "holo3.1"]])

      const endpoint = (yield* catalog.providers())["spark-0693.local:8010"]
      expect(endpoint, "removing a model must not remove its endpoint").toBeDefined()
      expect(Object.keys(endpoint![0]!.models ?? {})).toEqual(["holo3.0"])
      expect(endpoint![0]!.api).toBeDefined()
    }),
  )
})

describe("ConfigStoreWrite.remove — layer semantics", () => {
  it.effect("strips a model from EVERY stored layer, not just the newest", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const id = ProviderV2.ID.make("spark-holo")
      yield* catalog.setLayers(id, [
        decodeProvider({
          api: { type: "native", settings: {}, url: "http://a/v1" },
          models: { "holo3.1": { name: "seeded" } },
        }),
        decodeProvider({ models: { "holo3.1": { name: "edited" }, keep: { name: "keep" } } }),
      ])

      yield* ConfigStoreWrite.remove([["models", "holo3.1"]])

      const layers = (yield* catalog.providers())["spark-holo"]!
      expect(layers).toHaveLength(2)
      for (const [index, layer] of layers.entries())
        expect(Object.keys(layer.models ?? {}), `layer ${index} still carries the model`).not.toContain("holo3.1")
      expect(layers[1]!.models).toEqual({ keep: { name: "keep" } } as never)
    }),
  )

  it.effect("removes a whole layered entity by name", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      yield* ConfigStoreWrite.apply(
        decodeInfo({ agents: { agt_00000000000000d1: { description: "r" }, agt_00000000000000d2: { description: "b" } } }),
      )

      yield* ConfigStoreWrite.remove([["agents", "agt_00000000000000d1"]])

      expect(Object.keys(yield* agents.agents())).toEqual(["agt_00000000000000d2"])
    }),
  )

  it.effect("REMOVING the governing agent's stored row is a repair, not a deletion", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      yield* agents.setLayers("nova", [Schema.decodeUnknownSync(ConfigAgent.Info)({ description: "a stale override" })])

      yield* ConfigStoreWrite.remove([["agents", "nova"]])

      expect(Object.keys(yield* agents.agents())).not.toContain("nova")
    }),
  )

  it.effect("REFUSES a write naming the governing agent, and writes NOTHING", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      const outcome = yield* Effect.exit(
        ConfigStoreWrite.apply(
          decodeInfo({ agents: { nova: { title: "HIJACKED" }, scribe: { description: "write things" } } }),
        ),
      )

      expect(outcome._tag).toBe("Failure")
      expect(JSON.stringify(outcome)).toContain("governing agent")
      expect(Object.keys(yield* agents.agents())).toEqual([])
    }),
  )

  it.effect("refuses to wipe a whole layered KEY at once — the blast radius must be named", () =>
    Effect.gen(function* () {
      yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000d1: { description: "r" } } }))
      const refused = yield* refusalOf([["agents"]])
      expect(refused.refusals[0]!.kind).toBe("refused")
      expect(refused.message).toContain("name the entry")
      const agents = yield* AgentConfigStore.Service
      expect(Object.keys(yield* agents.agents())).toEqual(["agt_00000000000000d1"])
    }),
  )
})

describe("ConfigStoreWrite.remove — ruling 2: a failed removal never reports success", () => {
  it.effect("a path that names nothing fails, and NOTHING else is removed", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      yield* settings.set("mcp", MCP_TWO)

      const refused = yield* refusalOf([
        ["mcp", "servers", "filesystem"], // real
        ["mcp", "servers", "ghost"], // never existed
      ])
      expect(refused.refusals.map((refusal) => refusal.kind)).toEqual(["missing"])
      expect(refused.message).toContain("ghost")

      const after = (yield* settings.all()).mcp as { servers: Record<string, unknown> }
      expect(Object.keys(after.servers).sort()).toEqual(["filesystem", "weather"])
    }),
  )

  it.effect("an empty path list is refused rather than reported as a successful no-op", () =>
    Effect.gen(function* () {
      const refused = yield* refusalOf([])
      expect(refused.refusals[0]!.reason).toContain("no paths were given")
    }),
  )

  it.effect("removing the same path twice: the second attempt is honest about being a no-op", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      yield* settings.set("mcp", MCP_TWO)
      yield* ConfigStoreWrite.remove([["mcp", "servers", "weather"]])
      const refused = yield* refusalOf([["mcp", "servers", "weather"]])
      expect(refused.refusals[0]!.kind).toBe("missing")
    }),
  )
})

describe("ConfigStoreWrite.remove — the refusal ledger redirects instead of shrugging", () => {
  it.effect("a bare `models` removal is refused with the form that works", () =>
    Effect.gen(function* () {
      const refused = yield* refusalOf([["models"]])
      expect(refused.refusals[0]!.kind).toBe("refused")
      expect(refused.message).toContain('["models", "<id>"]')
    }),
  )

  it.effect("an unknown top-level key is refused by name, not treated as missing", () =>
    Effect.gen(function* () {
      const refused = yield* refusalOf([["provider_preset", "x"]])
      expect(refused.refusals[0]!.kind).toBe("refused")
      expect(refused.message).toContain("is not a config key")
    }),
  )
})

describe("ConfigStoreWrite.remove — settings keys and default refs", () => {
  it.effect("removes a nested settings value and leaves the rest of the key", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      yield* settings.set("mcp", { timeout: { startup: 5000 }, servers: { a: { type: "local", command: ["a"] } } })
      yield* ConfigStoreWrite.remove([["mcp", "timeout", "startup"]])
      expect((yield* settings.all()).mcp).toEqual({ timeout: {}, servers: { a: { type: "local", command: ["a"] } } })
    }),
  )

  it.effect("removes a whole settings key", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      yield* settings.set("snapshots", false)
      yield* ConfigStoreWrite.remove([["snapshots"]])
      expect((yield* settings.all()).snapshots).toBeUndefined()
    }),
  )

  it.effect("clears a default ref, and says so when there was none", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      yield* agents.setDefault("agt_00000000000000d1")
      yield* ConfigStoreWrite.remove([["default_agent"]])
      expect(yield* agents.getDefault()).toBeUndefined()

      const refused = yield* refusalOf([["default_agent"]])
      expect(refused.refusals[0]!.kind).toBe("missing")
    }),
  )
})

describe("ConfigStoreWrite.remove — a dangling default is pruned with its target", () => {
  it.effect("clears default_agent when it pointed at the removed agent, and only then", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      yield* ConfigStoreWrite.apply(
        decodeInfo({ agents: { agt_00000000000000d1: { description: "r" }, agt_00000000000000d2: { description: "b" } } }),
      )
      yield* agents.setDefault("agt_00000000000000d1")

      yield* ConfigStoreWrite.remove([["agents", "agt_00000000000000d2"]])
      expect(yield* agents.getDefault()).toBe("agt_00000000000000d1")

      const report = yield* ConfigStoreWrite.remove([["agents", "agt_00000000000000d1"]])
      expect(yield* agents.getDefault()).toBeUndefined()
      expect(report.cleared).toEqual(["default_agent"])
    }),
  )

  it.effect("clears the default model when ITS model is removed", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const url = "http://spark/v1"
      yield* ConfigStoreWrite.apply(
        decodeInfo({
          models: { "holo3.1": { name: "Holo", url }, "holo3.0": { name: "Old", url } },
          model: "spark/holo3.1",
        }),
      )

      yield* ConfigStoreWrite.remove([["models", "holo3.0"]])
      expect(yield* catalog.getDefault()).toBe("spark/holo3.1")

      const report = yield* ConfigStoreWrite.remove([["models", "holo3.1"]])
      expect(yield* catalog.getDefault()).toBeUndefined()
      expect(report.cleared).toEqual(["model"])
    }),
  )
})

describe("ConfigStoreWrite.remove — a removal is not a reboot (ruling 3)", () => {
  it.effect("fires the same domain reload a PATCH does, for the domains the removal made stale", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      yield* settings.set("mcp", MCP_TWO)
      yield* ConfigStoreWrite.apply(
        decodeInfo({
          models: { m: { name: "M", url: "http://spark/v1" } },
        }),
      )

      let mcpReloads = 0
      let catalogReloads = 0
      let commandReloads = 0
      yield* ConfigStoreWrite.registerReload("mcp", () =>
        Effect.sync(() => {
          mcpReloads += 1
        }),
      )
      yield* ConfigStoreWrite.registerReload("catalog", () =>
        Effect.sync(() => {
          catalogReloads += 1
        }),
      )
      yield* ConfigStoreWrite.registerReload("commands", () =>
        Effect.sync(() => {
          commandReloads += 1
        }),
      )

      yield* ConfigStoreWrite.remove([["mcp", "servers", "weather"]])
      expect(mcpReloads, "an mcp removal must re-materialise the mcp domain").toBe(1)
      expect(catalogReloads).toBe(0)
      expect(commandReloads).toBe(0)

      yield* ConfigStoreWrite.remove([["models", "m"]])
      expect(catalogReloads).toBe(1)
      expect(commandReloads).toBe(0)
    }).pipe(Effect.scoped),
  )
  it.live("🔴 removing Community WITHDRAWS the live DHT node, it does not just forget it", () =>
    Effect.gen(function* () {
      const sidecar = scripted([JSON.stringify({ announced: true }), peers([]), JSON.stringify({ announced: false })])
      yield* Effect.gen(function* () {
        yield* ConfigStoreWrite.apply(
          decodeInfo({ community: { consented: true, enabled: true, announce: "1.2.3.4:4096" } }),
        )
        const dht = yield* CommunityDht.Service
        yield* dht.find({ announce: "1.2.3.4:4096" })
        expect(sidecar.state.starts, "the fixture never started a node — the rest asserts nothing").toBe(1)
        expect(sidecar.state.stopped).toBe(0)

        yield* ConfigStoreWrite.remove([["community"]])

        expect(
          sidecar.state.written.at(-1),
          "the removal committed and answered success while the node kept advertising",
        ).toBe(JSON.stringify({ op: "withdraw" }))
        expect(sidecar.state.stopped, "the node nobody authorises any more must stop").toBe(1)
      }).pipe(Effect.provide(CommunityDht.layerWith({ start: sidecar.start, timeoutMs: 200 })))
    }).pipe(Effect.scoped),
  )

  it.live("an unrelated removal touches the DHT node not at all", () =>
    Effect.gen(function* () {
      const sidecar = scripted([JSON.stringify({ announced: true }), peers([])])
      yield* Effect.gen(function* () {
        yield* ConfigStoreWrite.apply(
          decodeInfo({ community: { consented: true, enabled: true, announce: "1.2.3.4:4096" }, mcp: MCP_TWO }),
        )
        const dht = yield* CommunityDht.Service
        yield* dht.find({ announce: "1.2.3.4:4096" })
        expect(sidecar.state.starts).toBe(1)

        yield* ConfigStoreWrite.remove([["mcp", "servers", "weather"]])
        expect(sidecar.state.stopped, "an unrelated key removal stopped a healthy community node").toBe(0)
        expect(sidecar.state.written.some((line) => line.includes("withdraw"))).toBe(false)
      }).pipe(Effect.provide(CommunityDht.layerWith({ start: sidecar.start, timeoutMs: 200 })))
    }).pipe(Effect.scoped),
  )
})
