import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Config } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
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

const NO_ROUTE = "has no removal route"

describe("the config removal ledger", () => {
  it.effect("every Config.Info key either routes for removal or is refused BY NAME", () =>
    Effect.gen(function* () {
      const unroutable: string[] = []
      for (const key of Object.keys(Config.Info.fields)) {
        const refused = yield* Effect.flip(ConfigStoreWrite.remove([[key]]))
        if (refused.refusals.some((refusal) => refusal.reason.includes(NO_ROUTE))) unroutable.push(key)
      }
      expect(
        unroutable,
        `these Config.Info keys cannot be removed through any surface. Give each a removal arm in ` +
          `config-store-write.ts (settings keys and layered stores route automatically), or add it to ` +
          `REMOVE_REFUSED_KEYS with the operation that DOES work — a bare "you cannot delete this" is ` +
          `the self-healing law failing quietly.`,
      ).toEqual([])
    }),
  )

  it.effect("every REMOVE_REFUSED_KEYS entry still names a live Config.Info key", () =>
    Effect.gen(function* () {
      const declared = new Set(Object.keys(Config.Info.fields))
      const stale = [...ConfigStoreWrite.REMOVE_REFUSED_KEYS.keys()].filter((key) => !declared.has(key))
      expect(stale, "drop these ledger entries — the keys are gone").toEqual([])
      return yield* Effect.void
    }),
  )

  it.effect("every refusal reason names an alternative rather than shrugging", () =>
    Effect.gen(function* () {
      for (const [key, reason] of ConfigStoreWrite.REMOVE_REFUSED_KEYS) {
        const redirects =
          reason.includes("PATCH /config") || reason.includes('["providers"') || reason.includes("nothing to remove")
        expect(redirects, `REMOVE_REFUSED_KEYS["${key}"] refuses without naming what to do instead`).toBe(true)
      }
      return yield* Effect.void
    }),
  )
})
