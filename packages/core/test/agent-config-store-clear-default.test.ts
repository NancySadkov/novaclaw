import { describe, expect } from "bun:test"
import { sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, AgentConfigStore.node])))
const decodeAgent = Schema.decodeUnknownSync(ConfigAgent.Info)

const defaultAgentRows = Effect.gen(function* () {
  const { db } = yield* Database.Service
  const row = (yield* db
    .get(sql`SELECT count(*) AS count FROM agent_setting WHERE key = 'default_agent'`)
    .pipe(Effect.orDie)) as { count: number }
  return row.count
})

describe("AgentConfigStore.clearDefault", () => {
  it.effect("removes the ref AND its row, so setDefaultIfEmpty seeds again afterwards", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      yield* store.setLayers("reviewer", [decodeAgent({ description: "review things" })])
      yield* store.setDefault("reviewer")
      yield* store.removeAgent("reviewer")
      expect(yield* store.isEmpty()).toBe(true)

      expect(yield* store.getDefault()).toBe("reviewer")
      expect(yield* defaultAgentRows).toBe(1)

      yield* store.clearDefault()
      expect(yield* store.getDefault()).toBeUndefined()
      expect(yield* defaultAgentRows).toBe(0)

      yield* store.setDefaultIfEmpty("build")
      expect(yield* store.getDefault()).toBe("build")
      expect(yield* defaultAgentRows).toBe(1)
    }),
  )

  it.effect("clearing when nothing is set is a no-op, and leaves other agent settings alone", () =>
    Effect.gen(function* () {
      const store = yield* AgentConfigStore.Service
      const { db } = yield* Database.Service
      yield* db
        .run(
          sql`INSERT INTO agent_setting (key, value, time_created, time_updated)
                 VALUES ('unrelated', '"keep me"', 0, 0)`,
        )
        .pipe(Effect.orDie)

      yield* store.clearDefault()
      expect(yield* store.getDefault()).toBeUndefined()

      const survivor = (yield* db
        .get(sql`SELECT count(*) AS count FROM agent_setting WHERE key = 'unrelated'`)
        .pipe(Effect.orDie)) as { count: number }
      expect(survivor.count).toBe(1)
    }),
  )
})
