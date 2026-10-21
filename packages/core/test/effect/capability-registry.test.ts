import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { CapabilityRegistry } from "@novaclaw/core/effect/capability-registry"
import { LayerNode } from "@novaclaw/core/effect/layer-node"

describe("capability registry", () => {
  test("an application graph with no capabilities exposes an empty registry", async () => {
    const graph = AppNodeBuilder.build(LayerNode.group([CapabilityRegistry.node]))
    const program = Effect.gen(function* () {
      const registry = yield* CapabilityRegistry.Service
      expect(yield* registry.inspect()).toEqual([])
      expect(yield* registry.lines()).toEqual([])
    }).pipe(Effect.provide(graph))

    await Effect.runPromise(program)
  })
})
