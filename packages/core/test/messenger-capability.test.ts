import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { MessengerGateway } from "@novaclaw/core/messenger/gateway"

describe("messenger capability", () => {
  test("a gateway that cannot be constructed does not reach boot, and repairs in place", async () => {
    let refuse = true
    let builds = 0
    const poisoned = Layer.effect(
      MessengerGateway.Service,
      Effect.sync(() => {
        builds++
        if (refuse) throw new Error("forced messenger boot defect")
        return MessengerGateway.Service.of({} as never)
      }),
    )
    const graph = AppNodeBuilder.build(LayerNode.group([MessengerGateway.capabilityNode]), [
      [MessengerGateway.node, poisoned],
    ])

    await Effect.runPromise(
      Effect.gen(function* () {
        const capability = yield* MessengerGateway.capabilityNode.service

        expect(yield* capability.status).toEqual({ state: "idle" })
        expect(builds).toBe(0)

        const result = yield* capability.get
        expect(result.ok).toBe(false)
        expect(yield* capability.status).toMatchObject({
          state: "unavailable",
          reason: { capability: "messenger", kind: "failed" },
          attempts: 1,
        })

        yield* capability.get
        expect(builds).toBe(1)

        refuse = false
        expect(yield* capability.retry).toMatchObject({ state: "ready" })
        expect(builds).toBe(2)
      }).pipe(Effect.provide(graph)),
    )
  })
})
