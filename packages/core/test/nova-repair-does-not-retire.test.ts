import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { AgentRemoval } from "@novaclaw/core/agent/removal"
import { AgentV2 } from "@novaclaw/core/agent"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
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

const announcements = <R>(body: (seen: string[]) => Effect.Effect<void, never, R>) =>
  Effect.gen(function* () {
    const seen: string[] = []
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* AgentRemoval.register((id) => Effect.sync(() => void seen.push(id)))
        yield* body(seen)
      }),
    )
    return seen
  })

describe("removing an agent's config row", () => {
  it.effect("🔴 NOVA's removal announces NOTHING — the repair is not a retirement", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      yield* store.setLayers(AgentV2.NOVA_ID, [{ system: "a stale override" } as never])

      const seen = yield* announcements((_) =>
        ConfigStoreWrite.remove([["agents", AgentV2.NOVA_ID]]).pipe(Effect.orDie, Effect.asVoid),
      )

      expect((yield* store.agents())[AgentV2.NOVA_ID] ?? []).toEqual([])
      expect(seen).toEqual([])
    }),
  )

  it.effect("🔴 an ordinary colleague's removal DOES announce — the control", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      yield* store.setLayers("theron", [{ system: "a real colleague" } as never])

      const seen = yield* announcements((_) =>
        ConfigStoreWrite.remove([["agents", "theron"]]).pipe(Effect.orDie, Effect.asVoid),
      )

      expect(seen).toEqual(["theron"])
    }),
  )

  it.effect("keeps the officer row when its retirement barrier defects", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      yield* store.setLayers("theron", [{ system: "a real colleague" } as never])

      const result = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* AgentRemoval.register(() => Effect.die("worker purge failed"))
          return yield* ConfigStoreWrite.remove([["agents", "theron"]]).pipe(Effect.exit)
        }),
      )

      expect(result._tag).toBe("Failure")
      expect((yield* store.agents())["theron"]).toBeDefined()
    }),
  )
})
