import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AgentRemoval } from "@novaclaw/core/agent/removal"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, EventV2.node])))

describe("the registry between the config door and the retirement", () => {
  it.effect("announcing with nobody registered is not an error", () =>
    Effect.gen(function* () {
      yield* AgentRemoval.announce("theron")
    }),
  )

  it.effect("a registered listener receives the id, and deregisters with its scope", () =>
    Effect.gen(function* () {
      const seen: string[] = []
      const { db } = yield* Database.Service
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* AgentRemoval.register((id) => Effect.sync(() => void seen.push(id)))
          expect(AgentRemoval.registered(db)).toBeGreaterThan(0)
          yield* AgentRemoval.announce("theron")
        }),
      )
      expect(seen).toEqual(["theron"])
      yield* AgentRemoval.announce("theron")
      expect(seen).toEqual(["theron"])
    }),
  )

  it.effect("a listener defect propagates and prevents the identity-removal phase", () =>
    Effect.gen(function* () {
      const seen: string[] = []
      const result = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* AgentRemoval.register(() => Effect.die("retirement exploded"))
          yield* AgentRemoval.register((id) => Effect.sync(() => void seen.push(id)))
          return yield* AgentRemoval.announce("theron").pipe(Effect.exit)
        }),
      )
      expect(result._tag).toBe("Failure")
      expect(seen).toEqual([])
    }),
  )
})
