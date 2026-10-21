import { describe, expect } from "bun:test"
import { Effect, Exit, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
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
    LayerNode.group([
      Database.node,
      SettingsConfigStore.node,
      CatalogStore.node,
      AgentConfigStore.node,
    ]),
  ),
)

const decodeProvider = Schema.decodeUnknownSync(ConfigProvider.Info)
const decodeAgent = Schema.decodeUnknownSync(ConfigAgent.Info)

const HOST = ProviderV2.ID.make("atomic.test")
const REF = `${HOST}/drop`

const deleteBody = (fail: boolean) =>
  Effect.gen(function* () {
    const catalog = yield* CatalogStore.Service
    const agents = yield* AgentConfigStore.Service
    const settings = yield* SettingsConfigStore.Service
    yield* catalog.removeModel(HOST, "drop")
    const repinned = AgentConfigStore.repinModelWhere(
      (yield* agents.agents())["officer"] ?? [],
      (named) => named === REF,
      "elsewhere/keep",
    )
    if (repinned !== undefined) yield* agents.setLayers("officer", repinned)
    yield* settings.update("provider_recovery", (current) => {
      const state = ProviderRecovery.decode(current)
      return Object.fromEntries(Object.entries(state).filter(([key]) => key !== REF))
    })
    if (fail) return yield* Effect.fail(new Error("the repair failed after the delete"))
  })

const seed = Effect.gen(function* () {
  const catalog = yield* CatalogStore.Service
  const agents = yield* AgentConfigStore.Service
  const settings = yield* SettingsConfigStore.Service
  yield* catalog.setLayers(HOST, [
    decodeProvider({
      name: "Atomic",
      api: { type: "native", url: "https://atomic.test/v1", settings: {} },
      models: { drop: { name: "Drop" }, keep: { name: "Keep" } },
    }),
  ])
  yield* agents.setLayers("officer", [decodeAgent({ model: REF })])
  yield* settings.update("provider_recovery", () => ({ [REF]: { failures: 2, next: 0, reason: "HTTP 500" } }))
})

describe("a delete's repair rolls back with the delete", () => {
  it.live("a failure inside the transaction leaves the model, the pin and the ledger row exactly as they were", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const agents = yield* AgentConfigStore.Service
      const settings = yield* SettingsConfigStore.Service
      const { db } = yield* Database.Service
      yield* seed

      const exit = yield* db.transaction(() => deleteBody(true)).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)

      expect(Object.keys((yield* catalog.providers())[HOST]?.[0]?.models ?? {})).toEqual(["drop", "keep"])
      expect(AgentConfigStore.fold((yield* agents.agents())["officer"] ?? [])?.model).toBe(REF)
      expect(Object.keys(ProviderRecovery.decode((yield* settings.all())["provider_recovery"]))).toEqual([REF])
    }),
  )

  it.live("the same body commits all three together when nothing fails", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const agents = yield* AgentConfigStore.Service
      const settings = yield* SettingsConfigStore.Service
      const { db } = yield* Database.Service
      yield* seed

      yield* db.transaction(() => deleteBody(false))

      expect(Object.keys((yield* catalog.providers())[HOST]?.[0]?.models ?? {})).toEqual(["keep"])
      expect(AgentConfigStore.fold((yield* agents.agents())["officer"] ?? [])?.model).toBe("elsewhere/keep")
      expect(Object.keys(ProviderRecovery.decode((yield* settings.all())["provider_recovery"]))).toEqual([])
    }),
  )

  it.live("without the transaction the very same body leaves the delete half-applied", () =>
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const agents = yield* AgentConfigStore.Service
      const settings = yield* SettingsConfigStore.Service
      yield* seed

      const exit = yield* deleteBody(true).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)

      expect(Object.keys((yield* catalog.providers())[HOST]?.[0]?.models ?? {})).toEqual(["keep"])
      expect(AgentConfigStore.fold((yield* agents.agents())["officer"] ?? [])?.model).toBe("elsewhere/keep")
      expect(Object.keys(ProviderRecovery.decode((yield* settings.all())["provider_recovery"]))).toEqual([])
    }),
  )
})
