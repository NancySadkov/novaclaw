import { describe, expect } from "bun:test"
import { Effect, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogGhosts } from "@novaclaw/core/catalog/ghosts"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { ConfigProvider } from "@novaclaw/core/config/provider"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { ProviderV2 } from "@novaclaw/core/provider"
import { ProviderRecovery } from "@novaclaw/core/session/runner/provider-recovery"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { Database } from "../src/database/database"
import { testEffect } from "./lib/effect"


const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, SettingsConfigStore.node, CatalogStore.node, AgentConfigStore.node]),
  ),
)

const decodeProvider = Schema.decodeUnknownSync(ConfigProvider.Info)
const decodeAgent = Schema.decodeUnknownSync(ConfigAgent.Info)

const HOST = ProviderV2.ID.make("ghost.test")
const GHOST = `${HOST}/gone`
const SERVED = `${HOST}/keep`

const seedCatalog = (models: Record<string, unknown>) =>
  Effect.gen(function* () {
    const catalog = yield* CatalogStore.Service
    yield* catalog.setLayers(HOST, [
      decodeProvider({ name: "Ghost", api: { type: "native", url: "https://ghost.test/v1", settings: {} }, models }),
    ])
  })

const state = Effect.gen(function* () {
  const catalog = yield* CatalogStore.Service
  const agents = yield* AgentConfigStore.Service
  const settings = yield* SettingsConfigStore.Service
  const all = yield* settings.all()
  return {
    default: yield* catalog.getDefault(),
    pin: AgentConfigStore.fold((yield* agents.agents())["officer"] ?? [])?.model,
    ledger: Object.keys(ProviderRecovery.decode(all["provider_recovery"])),
    devices: Object.keys((all["devices"] ?? {}) as Record<string, unknown>),
  }
})

describe("the ghost sweep", () => {
  it.effect("switches an officer pinned to an unserved model onto the default, and drops its rows", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const agents = yield* AgentConfigStore.Service
      const settings = yield* SettingsConfigStore.Service
      yield* seedCatalog({ keep: { name: "Keep" } })
      yield* catalog.setDefault(SERVED)
      yield* agents.setLayers("officer", [decodeAgent({ model: GHOST })])
      yield* settings.update("provider_recovery", () => ({ [GHOST]: { failures: 36, next: 0, reason: "gone" } }))
      yield* settings.set("devices", { [GHOST]: { concurrency: 1 } })

      const report = yield* CatalogGhosts.pruneGhosts()

      const after = yield* state
      expect(after.default).toBe(SERVED)
      expect(after.pin).toBe(SERVED)
      expect(after.ledger).toEqual([])
      expect(after.devices).toEqual([])
      expect(report.ghosts).toEqual([GHOST])
      expect(report.repinned).toEqual(["officer"])
      expect(report.agents).toBe(true)
      expect(report.devices).toBe(true)
      expect(report.recovery).toBe(true)
    }),
  )

  it.effect("a default that is itself a ghost is cleared, and its officers go back to inheriting", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      yield* seedCatalog({ keep: { name: "Keep" } })
      const catalog = yield* CatalogStore.Service
      yield* catalog.setDefault(GHOST)
      yield* agents.setLayers("officer", [decodeAgent({ model: GHOST })])

      const report = yield* CatalogGhosts.pruneGhosts()

      expect(yield* state).toEqual({ default: undefined, pin: undefined, ledger: [], devices: [] })
      expect(report.defaultCleared).toBe(true)
    }),
  )

  it.effect("an officer pinned to a model the catalog DOES serve is left alone", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      yield* seedCatalog({ keep: { name: "Keep" } })
      const catalog = yield* CatalogStore.Service
      yield* catalog.setDefault(SERVED)
      yield* agents.setLayers("officer", [decodeAgent({ model: SERVED })])

      const report = yield* CatalogGhosts.pruneGhosts()

      expect(yield* state).toEqual({ default: SERVED, pin: SERVED, ledger: [], devices: [] })
      expect(report.repinned).toEqual([])
      expect(report.ghosts).toEqual([])
    }),
  )

  it.effect("NEGATIVE CONTROL: an empty catalog is never swept", () =>
    Effect.gen(function* () {
      const agents = yield* AgentConfigStore.Service
      const catalog = yield* CatalogStore.Service
      const settings = yield* SettingsConfigStore.Service
      yield* catalog.setDefault(`${HOST}/keep`)
      yield* agents.setLayers("officer", [decodeAgent({ model: GHOST })])
      yield* settings.update("provider_recovery", () => ({ [GHOST]: { failures: 3, next: 0 } }))
      const before = yield* state

      const boot = yield* CatalogGhosts.sweepAtBoot()

      expect(boot.swept).toBe(false)
      expect(yield* state).toEqual(before)

      yield* seedCatalog({ keep: { name: "Keep" } })
      expect((yield* CatalogGhosts.sweepAtBoot()).swept).toBe(true)
      expect(yield* state).toEqual({ default: SERVED, pin: SERVED, ledger: [], devices: [] })
    }),
  )
})

describe("CatalogGhosts ref arithmetic", () => {
  it.effect("folds the served refs out of every provider's layers, and names only the unserved", () =>
    Effect.gen(function* () {
      const served = CatalogGhosts.servedRefs({
        "a.test": [{ models: { one: {}, two: {} } }, { models: { three: {} } }],
        "b.test": [{ models: {} }],
      })
      expect([...served].sort()).toEqual(["a.test/one", "a.test/three", "a.test/two"])
      expect(CatalogGhosts.ghostsAmong(served, ["a.test/one", "a.test/gone", "c.test/x"])).toEqual([
        "a.test/gone",
        "c.test/x",
      ])
    }),
  )
})
