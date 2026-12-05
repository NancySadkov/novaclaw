import { describe, expect } from "bun:test"
import { Effect, Exit, Schema } from "effect"
import { Config as ConfigV2 } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Database } from "@novaclaw/core/database/database"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Config } from "@/config/config"
import { Format } from "@/format"
import { InstanceState } from "@/effect/instance-state"
import { testEffect } from "../lib/effect"


const configStores = LayerNode.compile(
  LayerNode.group([
    Database.node,
    AgentConfigStore.node,
    CatalogStore.node,
    CommandConfigStore.node,
    ReferenceConfigStore.node,
    SettingsConfigStore.node,
  ]),
)

const applyPatch = (patch: Record<string, unknown>) =>
  ConfigStoreWrite.apply(Schema.decodeUnknownSync(ConfigV2.Info)(patch)).pipe(Effect.provide(configStores))

const it = testEffect(LayerNode.compile(LayerNode.group([Config.node, Format.node])))

describe("B7 tier-3 — the merged instance document is refreshed by a config write", () => {
  it.instance(
    "`snapshots` is live after a write, with no instance teardown",
    () =>
      Effect.gen(function* () {
        expect((yield* Config.use.get()).snapshots).toBe(true)

        const before = ConfigStoreWrite.reloadsDispatched("instance_config")
        yield* applyPatch({ snapshots: false })

        expect((yield* Config.use.get()).snapshots).toBe(false)
        expect(ConfigStoreWrite.reloadsDispatched("instance_config")).toBeGreaterThan(before)
      }),
    { config: { snapshots: true } },
  )

  it.instance(
    "an UNRELATED key costs the document nothing — the per-key discipline is real",
    () =>
      Effect.gen(function* () {
        yield* Config.use.get()
        const before = ConfigStoreWrite.reloadsDispatched("instance_config")
        const formatter = ConfigStoreWrite.reloadsDispatched("formatter")
        yield* applyPatch({ folder_bookmarks: ["b7-tier3-probe"] })
        expect(ConfigStoreWrite.reloadsDispatched("instance_config")).toBe(before)
        expect(ConfigStoreWrite.reloadsDispatched("formatter")).toBe(formatter)
      }),
    { config: { folder_bookmarks: ["before"] } },
  )
})

describe("B7 tier-3 — a FAILED rebuild leaves the instance stale, never broken", () => {
  it.instance("the previous value survives and the failure is re-raised", () =>
    Effect.gen(function* () {
      let attempt = 0
      const state = yield* InstanceState.makeRematerializable(() =>
        Effect.suspend(() => (attempt++ === 0 ? Effect.succeed("good") : Effect.fail("rebuild exploded"))),
      )
      expect(yield* InstanceState.get(state)).toBe("good")

      const exit = yield* Effect.exit(InstanceState.rematerializeAll(state))
      expect(Exit.isFailure(exit)).toBe(true)
      expect(yield* InstanceState.get(state)).toBe("good")
    }),
  )
})

describe("B7 tier-3 — the formatter table is re-derived by a config write", () => {
  it.instance(
    "turning formatters off in Settings applies without a restart",
    () =>
      Effect.gen(function* () {
        yield* Format.use.init()
        expect(ConfigStoreWrite.registeredReloads("formatter")).toBeGreaterThan(0)

        const before = ConfigStoreWrite.reloadsDispatched("formatter")
        yield* applyPatch({ formatter: false })
        expect(ConfigStoreWrite.reloadsDispatched("formatter")).toBeGreaterThan(before)

        expect(yield* Format.use.status()).toEqual([])
      }),
    { config: { formatter: true } },
  )
})
