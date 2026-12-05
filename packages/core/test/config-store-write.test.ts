import { describe, expect, test } from "bun:test"
import { Effect, Exit, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentLifecycle } from "@novaclaw/core/agent/lifecycle"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Config } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { ConfigProvider } from "@novaclaw/core/config/provider"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { ProviderV2 } from "@novaclaw/core/provider"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { LogSettings } from "@novaclaw/core/observability/log-settings"
import { Nudge } from "@novaclaw/core/nudge"
import { Global } from "@novaclaw/core/global"
import { Scratch } from "@novaclaw/core/scratch"
import path from "node:path"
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
const URL = "http://spark.test/v1"
const HOST = "spark.test"

describe("ConfigStoreWrite.mergePatch", () => {
  it.effect("merges objects deep, replaces arrays and primitives", () => {
    expect(ConfigStoreWrite.mergePatch({ a: { b: 1, c: 2 }, keep: true }, { a: { b: 9 } })).toEqual({
      a: { b: 9, c: 2 },
      keep: true,
    })
    expect(ConfigStoreWrite.mergePatch({ list: [1, 2, 3] }, { list: [9] })).toEqual({ list: [9] })
    expect(ConfigStoreWrite.mergePatch(undefined, { x: 1 })).toEqual({ x: 1 })
    expect(ConfigStoreWrite.mergePatch({ x: 1 }, null)).toBeNull()
    return Effect.void
  })
})

describe("ConfigStoreWrite.apply — inline credentials are relocated, never stored", () => {
  it.effect("moves every inline spelling to the endpoint row and strips it from the layer", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const applied = yield* ConfigStoreWrite.apply(
        decodeInfo({
          models: {
            "some-model": {
              url: URL,
              api: {
                type: "aisdk",
                package: "@ai-sdk/openai-compatible",
                url: URL,
                settings: { apiKey: "sk-inline", timeout: 30 },
              },
              request: { body: { apiKey: "sk-inline", temperature: 0.2 } },
              variants: [{ id: "high", body: { apiKey: "sk-inline" } }],
            },
          },
        }),
        { writer: "operator" },
      )
      expect(applied.has("models")).toBe(true)

      const credentials = yield* catalog.getCredentials()
      expect(Object.values(credentials)).toEqual(["sk-inline"])
      expect(Object.keys(credentials)).toHaveLength(1)
      expect(Object.keys(credentials)[0]).toContain(HOST)

      const stored = JSON.stringify(yield* catalog.providers())
      expect(stored).not.toContain("sk-inline")
      expect(stored).toContain("temperature")
      expect(stored).toContain("timeout")
    }),
  )

  it.effect("refuses two DIFFERENT keys in one entry, and writes nothing at all", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const refused = yield* ConfigStoreWrite.apply(
        decodeInfo({
          models: {
            "some-model": {
              url: URL,
              api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: URL, settings: { apiKey: "sk-one" } },
              request: { body: { apiKey: "sk-two" } },
            },
          },
        }),
        { writer: "operator" },
      ).pipe(Effect.exit)
      expect(Exit.isFailure(refused)).toBe(true)
      expect(yield* catalog.getCredentials()).toEqual({})
      expect(yield* catalog.providers()).toEqual({})
    }),
  )

  it.effect("refuses an inline key on an entry with no address — there is no endpoint to keep it on", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const refused = yield* ConfigStoreWrite.apply(
        decodeInfo({ models: { lonely: { request: { body: { apiKey: "sk-homeless" } } } } }),
        { writer: "operator" },
      ).pipe(Effect.exit)
      expect(Exit.isFailure(refused)).toBe(true)
      expect(yield* catalog.getCredentials()).toEqual({})
      expect(yield* catalog.providers()).toEqual({})
    }),
  )

  it.effect("nothing is relocated — or refused — when an entry carries no key", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      yield* ConfigStoreWrite.apply(
        decodeInfo({ models: { "some-model": { url: URL, api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: URL } } } }),
        { writer: "operator" },
      )
      expect(yield* catalog.getCredentials()).toEqual({})
      expect(Object.keys(yield* catalog.providers())).toEqual([HOST])
    }),
  )
})

describe("ConfigStoreWrite.apply", () => {
  it.effect("refuses retired internal roles atomically, including as the default officer", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      for (const id of ["general", "explore", "messenger", "recipe"]) {
        const created = yield* ConfigStoreWrite.apply(decodeInfo({ agents: { [id]: { mode: "primary" } } }), {
          writer: "operator",
        }).pipe(Effect.exit)
        expect(Exit.isFailure(created)).toBe(true)
        const selected = yield* ConfigStoreWrite.apply(decodeInfo({ default_agent: id }), { writer: "operator" }).pipe(
          Effect.exit,
        )
        expect(Exit.isFailure(selected)).toBe(true)
        expect((yield* agents.configured())[id]).toBeUndefined()
      }
    }),
  )
  it.effect("pausing a superior announces its whole subtree, so running descendants stop too", () =>
    Effect.gen(function* () {
      const changes: Array<{ readonly agentID: string; readonly paused: boolean }> = []
      yield* AgentLifecycle.register((change) => Effect.sync(() => void changes.push(change)))
      yield* ConfigStoreWrite.apply(
        decodeInfo({ agents: { agt_00000000000000b1: { mode: "primary" }, agt_00000000000000b2: { superior: "agt_00000000000000b1" }, agt_00000000000000b3: { superior: "agt_00000000000000b2" } } }),
      )
      changes.length = 0
      yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000b1: { disabled: true } } }))
      expect(changes.map((change) => `${change.agentID}:${change.paused}`).sort()).toEqual([
        "agt_00000000000000b1:true",
        "agt_00000000000000b2:true",
        "agt_00000000000000b3:true",
      ])
      changes.length = 0
      yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000b1: { disabled: false } } }))
      expect(changes.map((change) => `${change.agentID}:${change.paused}`).sort()).toEqual([
        "agt_00000000000000b1:false",
        "agt_00000000000000b2:false",
        "agt_00000000000000b3:false",
      ])
    }),
  )
  it.effect("a subordinate resumed by name runs under its paused superior, until the superior is paused again", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      const changes: Array<{ readonly agentID: string; readonly paused: boolean }> = []
      yield* AgentLifecycle.register((change) => Effect.sync(() => void changes.push(change)))
      yield* ConfigStoreWrite.apply(
        decodeInfo({ agents: { agt_00000000000000c1: { mode: "primary" }, agt_00000000000000c2: { superior: "agt_00000000000000c1" }, agt_00000000000000c3: { superior: "agt_00000000000000c1" } } }),
      )
      yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000c1: { disabled: true } } }))
      changes.length = 0
      yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000c2: { disabled: false } } }))
      expect(changes.map((change) => `${change.agentID}:${change.paused}`)).toEqual(["agt_00000000000000c2:false"])
      const resumed = AgentV2.effectivePausedFromStored(yield* agents.agents())
      expect([resumed.has("agt_00000000000000c1"), resumed.has("agt_00000000000000c2"), resumed.has("agt_00000000000000c3")]).toEqual([true, false, true])

      yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000c1: { disabled: false } } }))
      changes.length = 0
      yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000c1: { disabled: true } } }))
      expect(changes.map((change) => `${change.agentID}:${change.paused}`).sort()).toEqual([
        "agt_00000000000000c1:true",
        "agt_00000000000000c2:true",
        "agt_00000000000000c3:true",
      ])
      expect(AgentConfigStore.fold((yield* agents.agents()).agt_00000000000000c2 ?? [])?.disabled).toBeUndefined()
    }),
  )
  it.effect("routes log settings and updates the already-running hot-path projection", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      yield* ConfigStoreWrite.apply(
        decodeInfo({ log: { level: "warn", retention_days: 90, subsystems: { mcp: "debug" } } }),
      )
      expect((yield* settings.all()).log).toEqual({
        level: "warn",
        retention_days: 90,
        subsystems: { mcp: "debug" },
      })
      expect(LogSettings.level()).toBe("warn")
      expect(LogSettings.maxAgeMs()).toBe(90 * 24 * 60 * 60 * 1000)

      yield* ConfigStoreWrite.apply(decodeInfo({ log: { level: "error" } }))
      expect((yield* settings.all()).log).toEqual({
        level: "error",
        retention_days: 90,
        subsystems: { mcp: "debug" },
      })
      expect(LogSettings.level()).toBe("error")
      const stored = yield* ConfigStoreWrite.apply(
        decodeInfo({ storage: { max_database_mib: 1024, prune_interval_hours: 6 } }),
      )
      expect([...stored]).toEqual(["storage"])
      expect((yield* settings.all()).storage).toEqual({ max_database_mib: 1024, prune_interval_hours: 6 })
      yield* ConfigStoreWrite.apply(decodeInfo({ storage: { prune_interval_hours: 3 } }))
      expect((yield* settings.all()).storage).toEqual({ max_database_mib: 1024, prune_interval_hours: 3 })
      yield* settings.remove("storage")
      yield* settings.remove("log")
    }),
  )

  it.effect("routes settings keys with merge-in-place and reports consumed keys", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      yield* settings.set("storage", { max_database_mib: 2048, prune_interval_hours: 3 })

      const consumed = yield* ConfigStoreWrite.apply(
        decodeInfo({
          storage: { prune_interval_hours: 5 },
          snapshots: false,
          model_order: ["spark/m2", "spark/m1"],
          officer_order: ["theron", "aris"],
        }),
      )
      expect([...consumed].sort()).toEqual(["model_order", "officer_order", "snapshots", "storage"])

      const all = yield* settings.all()
      expect(all.storage).toEqual({ max_database_mib: 2048, prune_interval_hours: 5 })
      expect(all.snapshots).toBe(false)
      expect(all.model_order).toEqual(["spark/m2", "spark/m1"])
      expect(all.officer_order).toEqual(["theron", "aris"])
    }),
  )

  it.effect("folds a models patch into the ENDPOINT's stored layer and sets the default model", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const base = decodeProvider({
        name: "Spark",
        api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: URL },
        models: { m1: { name: "M1" } },
      })
      yield* catalog.setLayers(ProviderV2.ID.make(HOST), [base])

      const patch = decodeInfo({
        model: `${HOST}/m1`,
        models: { m1: { url: URL, name: "M1 renamed" } },
      })
      const consumed = yield* ConfigStoreWrite.apply(patch)
      expect([...consumed].sort()).toEqual(["model", "models"])

      const layers = (yield* catalog.providers())[HOST]!
      expect(layers).toHaveLength(1)
      expect(layers[0]?.models?.["m1"]?.name).toBe("M1 renamed")
      expect(layers[0]?.name).toBe("Spark")
      expect(yield* catalog.getDefault()).toBe(`${HOST}/m1`)
    }),
  )

  it.effect("repeated saves leave the layer count at one, newest value winning", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const write = (budget: number) =>
        ConfigStoreWrite.apply(
          decodeInfo({
            models: {
              m1: { url: URL, name: "M1", request: { body: { thinkingBudget: budget } } },
            },
          }),
        )

      for (const budget of [6000, 8000, 12000]) yield* write(budget)

      const layers = (yield* catalog.providers())[HOST]!
      expect(layers).toHaveLength(1)
      expect(layers[0]?.models?.["m1"]?.request?.body?.["thinkingBudget"]).toBe(12000)
    }),
  )

  it.effect("agents, commands and references collapse the same way", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      const commands = yield* CommandConfigStore.Service
      const references = yield* ReferenceConfigStore.Service

      for (const tag of ["first", "second"]) {
        yield* ConfigStoreWrite.apply(
          decodeInfo({
            agents: { build: { description: `agent ${tag}` } },
            commands: { deploy: { template: `run ${tag}` } },
            references: { docs: { path: `/docs/${tag}` } },
          }),
        )
      }

      const agentLayers = (yield* agents.agents())["build"]!
      const commandLayers = (yield* commands.commands())["deploy"]!
      const referenceLayers = (yield* references.references())["docs"]!
      expect(agentLayers).toHaveLength(1)
      expect(commandLayers).toHaveLength(1)
      expect(referenceLayers).toHaveLength(1)
      expect(agentLayers[0]?.description).toBe("agent second")
      expect(commandLayers[0]?.template).toBe("run second")
    }),
  )

  it.effect("collapses a pre-existing accumulated stack on the next write", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const layerOf = (fragment: Record<string, unknown>) => decodeProvider(fragment)
      yield* catalog.setLayers(ProviderV2.ID.make(HOST), [
        layerOf({
          name: "Spark",
          api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: URL },
          models: { m1: { name: "M1" } },
        }),
        layerOf({ models: { m1: { request: { body: { min_p: 0.05 } } } } }),
        layerOf({ models: { m2: { name: "M2" } } }),
      ])

      yield* ConfigStoreWrite.apply(decodeInfo({ models: { m1: { url: URL, name: "M1 final" } } }))

      const layers = (yield* catalog.providers())[HOST]!
      expect(layers).toHaveLength(1)
      expect(layers[0]?.name).toBe("Spark")
      expect(layers[0]?.models?.["m1"]?.name).toBe("M1 final")
      expect(layers[0]?.models?.["m1"]?.request?.body?.["min_p"]).toBe(0.05)
      expect(layers[0]?.models?.["m2"]?.name).toBe("M2")
    }),
  )

  it.effect("routes a settings key (folder_bookmarks)", () =>
    Effect.gen(function* () {
      const consumed = yield* ConfigStoreWrite.apply(
        decodeInfo({
          folder_bookmarks: ["neo"],
        }),
      )
      expect([...consumed].sort()).toEqual(["folder_bookmarks"])
      const settings = yield* SettingsConfigStore.Service
      const all = yield* settings.all()
      expect(all.folder_bookmarks).toEqual(["neo"])
    }),
  )

  it.effect("routes the models-primary `models` map into the catalog store", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const consumed = yield* ConfigStoreWrite.apply(
        decodeInfo({
          model: "qwen3.6-35b",
          models: { "qwen3.6-35b": { url: "http://10.0.0.5:8000/v1", name: "Qwen", taxonomy: "smart" } },
        }),
      )
      expect([...consumed].sort()).toEqual(["model", "models"])

      const layers = (yield* catalog.providers())["10.0.0.5:8000"]
      expect(layers).toHaveLength(1)
      expect(layers?.[0]?.api?.url).toBe("http://10.0.0.5:8000/v1")
      expect(layers?.[0]?.models?.["qwen3.6-35b"]?.name).toBe("Qwen")
      expect(yield* catalog.getDefault()).toBe("10.0.0.5:8000/qwen3.6-35b")
    }),
  )

  it.effect("a mid-apply failure rolls back every earlier store write", () =>
    Effect.gen(function* () {
      const references = yield* ReferenceConfigStore.Service
      const settings = yield* SettingsConfigStore.Service
      yield* settings.set("snapshots", false)
      yield* settings.set("log", { level: "info" })
      yield* settings.all()

      const failingReferences = ReferenceConfigStore.Service.of({
        references: () => references.references(),
        removeReference: (name) => references.removeReference(name),
        isEmpty: () => references.isEmpty(),
        setLayers: () => Effect.die(new Error("reference store write failed")),
      })

      const exit = yield* ConfigStoreWrite.apply(
        decodeInfo({
          snapshots: true,
          log: { level: "error" },
          references: { docs: "https://git.example.test/example/docs.git" },
        }),
      ).pipe(Effect.provideService(ReferenceConfigStore.Service, failingReferences), Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      expect((yield* settings.all()).snapshots).toBe(false)
      expect(LogSettings.level()).toBe("info")
      expect(yield* references.references()).toEqual({})
    }),
  )
})

describe("ConfigStoreWrite export→import round-trip (step 8)", () => {
  it.effect("overlay({}) exports the stores; wiping and re-importing reproduces the same document", () =>
    Effect.gen(function* () {
      yield* ConfigStoreWrite.apply(
        decodeInfo({
          snapshots: false,
          strict: { enabled: true, attempts: 2 },
          model: "spark/m1",
          default_agent: "build",
          models: { m1: { url: "http://spark/v1", name: "M1" } },
          agents: { build: { description: "the builder" } },
          commands: { review: { template: "review it" } },
          references: { docs: "https://git.example.test/example/docs.git" },
        }),
      )
      yield* ConfigStoreWrite.apply(decodeInfo({ models: { m1: { url: "http://spark/v1", name: "M1 v2" } } }))

      const exported = yield* ConfigStoreWrite.overlay({})
      expect((exported.models as Record<string, { name: string }>).m1?.name).toBe("M1 v2")

      const catalog = yield* CatalogStore.Service
      for (const id of Object.keys(yield* catalog.providers())) yield* catalog.removeProvider(ProviderV2.ID.make(id))
      const agents = yield* AgentConfigStore.Service
      for (const name of Object.keys(yield* agents.agents())) yield* agents.removeAgent(name)
      const commands = yield* CommandConfigStore.Service
      for (const name of Object.keys(yield* commands.commands())) yield* commands.removeCommand(name)
      const references = yield* ReferenceConfigStore.Service
      for (const name of Object.keys(yield* references.references())) yield* references.removeReference(name)
      const settings = yield* SettingsConfigStore.Service
      for (const key of Object.keys(yield* settings.all())) yield* settings.remove(key)

      yield* ConfigStoreWrite.apply(decodeInfo(exported))
      const reimported = yield* ConfigStoreWrite.overlay({})
      expect(reimported).toEqual(exported)
    }),
  )
})

describe("ConfigStoreWrite.overlay", () => {
  it.effect(
    "presents home-owned paths as portable while keeping absolute runtime paths and the project folder",
    () =>
      Effect.gen(function* () {
        const agents = yield* AgentConfigStore.Service
        const face = path.join(Scratch.forAgent("geryon"), "face.png")
        const project = path.resolve("C:/Work/project")
        yield* agents.setLayers("geryon", [
          Schema.decodeUnknownSync(ConfigAgent.Info)({ directory: project, avatar: face }),
        ])

        const runtime = (yield* ConfigStoreWrite.overlay({})) as {
          agents: Record<string, { directory: string; avatar: string }>
        }
        const settings = (yield* ConfigStoreWrite.overlay({}, "settings")) as typeof runtime
        const portable = (yield* ConfigStoreWrite.overlay({}, "portable")) as typeof runtime
        expect(runtime.agents.geryon.avatar).toBe(face)
        for (const view of [settings, portable]) {
          expect(view.agents.geryon.directory).toBe(project)
          expect(view.agents.geryon.avatar).toBe("novaclaw-home:/data/scratch/geryon/face.png")
        }
      }),
  )

  it.effect("shows officer Nudges in settings without adding them to stored export", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      yield* agents.setLayers("postal", [Schema.decodeUnknownSync(ConfigAgent.Info)({ title: "Postal agent" })])
      const stored = (yield* ConfigStoreWrite.overlay({})) as { agents?: Record<string, { nudges?: unknown[] }> }
      const settings = (yield* ConfigStoreWrite.overlay({}, "settings")) as {
        agents?: Record<string, { nudges?: { id: string }[] }>
      }
      expect(stored.agents?.nova).toBeUndefined()
      expect(stored.agents?.postal?.nudges).toBeUndefined()
      expect(settings.agents?.nova?.nudges?.map((item) => item.id)).toEqual(Nudge.defaults().map((item) => item.id))
      expect(settings.agents?.postal?.nudges?.map((item) => item.id)).toEqual(Nudge.defaults().map((item) => item.id))
    }),
  )

  it.effect("mirrors settings, the AUTHORED models shape, and defaults over the file view", () =>
    Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      yield* settings.set("strict", { enabled: true, attempts: 3 })
      const catalog = yield* CatalogStore.Service
      const info = decodeProvider({
        name: "Spark",
        api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url: URL },
        models: { m1: { name: "M1" } },
      })
      const rename = decodeProvider({ models: { m1: { name: "M1 renamed" } } })
      yield* catalog.setLayers(ProviderV2.ID.make(HOST), [info, rename])
      yield* catalog.setDefault(`${HOST}/m1`)

      const view = (yield* ConfigStoreWrite.overlay({ folder_bookmarks: ["from-file"], strict: { enabled: false } })) as {
        folder_bookmarks?: readonly string[]
        strict?: { enabled: boolean; attempts?: number }
        model?: string
        models?: Record<string, { name?: string; url?: string; endpointName?: string }>
      }
      expect(view.folder_bookmarks).toEqual(["from-file"])
      expect(view.strict).toEqual({ enabled: true, attempts: 3 })
      expect(view.model).toBe(`${HOST}/m1`)
      expect(view.models?.m1?.name).toBe("M1 renamed")
      expect(view.models?.m1?.url).toBe(URL)
      expect(view.models?.m1?.endpointName).toBe("Spark")
    }),
  )
})


describe("mergeCredentials", () => {
  const url = "https://api.example.com/v1"

  test("a second write MERGES: the endpoints the patch does not name keep their keys", () => {
    expect(ConfigStoreWrite.mergeCredentials({ [url]: "old" }, { "https://other.example.com": "k2" })).toEqual({
      [url]: "old",
      "https://other.example.com": "k2",
    })
  })

  test("an EMPTY STRING clears that endpoint, and only that one", () => {
    expect(ConfigStoreWrite.mergeCredentials({ [url]: "old", "https://other.example.com": "k2" }, { [url]: "" })).toEqual(
      { "https://other.example.com": "k2" },
    )
  })

  test("keys are canonicalized to the endpoint identity, so a spelling cannot become a second row", () => {
    expect(ConfigStoreWrite.mergeCredentials({}, { "https://api.example.com/v1/": "sk" })).toEqual({ [url]: "sk" })
  })

  test("a URL with no identity is stored as typed rather than dropped", () => {
    expect(ConfigStoreWrite.mergeCredentials({}, { "not a url": "sk" })).toEqual({ "not a url": "sk" })
  })
})


describe("ConfigStoreWrite.apply — an agent's name is its address, so it is unique", () => {
  it.effect("refuses a name another agent already holds, in any case, and lets an agent keep its own", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000f1: { name: "Elara" } } }), { writer: "operator" })
      const refused = yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000f2: { name: "  elara " } } }), {
        writer: "operator",
      }).pipe(Effect.exit)
      expect(Exit.isFailure(refused)).toBe(true)
      expect(String(Exit.isFailure(refused) ? refused.cause : "")).toContain('another agent is already called "elara"')
      expect((yield* agents.agents())["agt_00000000000000f2"]).toBeUndefined()
      const kept = yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000f1: { name: "Elara" } } }), {
        writer: "operator",
      }).pipe(Effect.exit)
      expect(Exit.isSuccess(kept)).toBe(true)
      const reused = yield* ConfigStoreWrite.apply(decodeInfo({ agents: { agt_00000000000000f2: { name: "Xenia" } } }), {
        writer: "operator",
      }).pipe(Effect.exit)
      expect(Exit.isSuccess(reused)).toBe(true)
    }),
  )

  it.effect("refuses to create an agent whose id is a name, and keeps ids for roles", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      const refused = yield* ConfigStoreWrite.apply(decodeInfo({ agents: { theron: { name: "Theron" } } }), {
        writer: "operator",
      }).pipe(Effect.exit)
      expect(Exit.isFailure(refused)).toBe(true)
      expect(String(Exit.isFailure(refused) ? refused.cause : "")).toContain("a new agent's id must be nameless")
      expect((yield* agents.agents())["theron"]).toBeUndefined()
      const role = yield* ConfigStoreWrite.apply(decodeInfo({ agents: { build: { description: "b" } } }), {
        writer: "operator",
      }).pipe(Effect.exit)
      expect(Exit.isSuccess(role)).toBe(true)
    }),
  )
})
