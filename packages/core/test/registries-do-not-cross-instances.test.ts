import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { AgentReassignment } from "@novaclaw/core/agent/reassignment"
import { AgentRemoval } from "@novaclaw/core/agent/removal"
import { AgentRetire } from "@novaclaw/core/agent/retire"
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


const instanceA = { instance: "A" }
const instanceB = { instance: "B" }
const inside = (graph: object) => Effect.provideService(Database.Service, { db: graph } as never)

const stubDb = (identity: object) => {
  const chain = identity as Record<string, unknown>
  for (const method of [
    "delete",
    "where",
    "update",
    "set",
    "select",
    "from",
    "orderBy",
    "limit",
    "insert",
    "values",
    "onConflictDoNothing",
  ])
    chain[method] = () => chain
  chain["run"] = () => Effect.void
  chain["all"] = () => Effect.succeed([])
  chain["get"] = () => Effect.succeed(undefined)
  return chain
}

describe("a registry belongs to one instance", () => {
  test("🔴 a removal announced in one instance does not reach the other's listener", async () => {
    const seenA: string[] = []
    const seenB: string[] = []
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* AgentRemoval.register((id) => Effect.sync(() => void seenA.push(id))).pipe(inside(instanceA))
          yield* AgentRemoval.register((id) => Effect.sync(() => void seenB.push(id))).pipe(inside(instanceB))
          expect(AgentRemoval.registered(instanceA)).toBe(1)
          expect(AgentRemoval.registered(instanceB)).toBe(1)
          yield* AgentRemoval.announce("theron").pipe(inside(instanceA))
        }),
      ),
    )
    expect(seenA).toEqual(["theron"])
    expect(seenB).toEqual([])
  })

  test("🔴 a reassignment announced in one instance does not deliver into the other's chat", async () => {
    const move = { agentID: "theron", from: "D:/old", to: "D:/ledger", ownScratch: false }
    const seenA: string[] = []
    const seenB: string[] = []
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const toA = (m: { agentID: string }) => Effect.sync(() => void seenA.push(m.agentID))
          const toB = (m: { agentID: string }) => Effect.sync(() => void seenB.push(m.agentID))
          yield* AgentReassignment.register(toA).pipe(inside(instanceA))
          yield* AgentReassignment.register(toB).pipe(inside(instanceB))
          yield* AgentReassignment.announce(move).pipe(inside(instanceA))
        }),
      ),
    )
    expect(seenA).toEqual(["theron"])
    expect(seenB).toEqual([])
  })

  test("🔴 a retirement runs its OWN instance's cleaners, and the wiring report answers for one", async () => {
    const dbA = stubDb({ instance: "A/db" })
    const dbB = stubDb({ instance: "B/db" })
    const ran: string[] = []
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* AgentRetire.registerCleaner("schedules", (id) =>
            Effect.sync(() => void ran.push(`A:schedules:${id}`)),
          ).pipe(inside(dbA))
          yield* AgentRetire.registerCleaner("workspace", (id) =>
            Effect.sync(() => void ran.push(`B:workspace:${id}`)),
          ).pipe(inside(dbB))

          expect(AgentRetire.registered(dbA)).toEqual(["schedules"])
          expect(AgentRetire.registered(dbB)).toEqual(["workspace"])

          yield* AgentRetire.everything({
            db: dbA as never,
            events: { publish: () => Effect.void } as never,
            agent: "wren",
            at: 1,
          })
        }),
      ),
    )
    expect(ran).toEqual(["A:schedules:wren"])
  })
})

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

describe("the config door reaches its own instance's listener", () => {
  it.effect("🔴 a removal through the real write path still announces to the graph that made it", () =>
    Effect.gen(function* () {
      const retired: string[] = []
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* AgentRemoval.register((id) => Effect.sync(() => void retired.push(id)))
          yield* ConfigStoreWrite.apply(
            Schema.decodeUnknownSync(Config.Info)({
              agents: { agt_0000000000000a01: { description: "r" }, agt_0000000000000b02: { description: "b" } },
            }),
          )
          yield* ConfigStoreWrite.remove([["agents", "agt_0000000000000a01"]])
        }),
      )
      expect(retired).toEqual(["agt_0000000000000a01"])
    }),
  )
})
