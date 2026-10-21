import { describe, expect, test } from "bun:test"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Node } from "@novaclaw/core/effect/app-node"
import { locationServices } from "@novaclaw/core/location-services"
import { ExternalToolSource } from "@novaclaw/core/tool/external-tool-source"
import { McpExternalToolSource } from "../src/mcp/external-tool-source"
import { EventV2Bridge } from "../src/event-v2-bridge"

describe("EventV2Bridge single-instance (F0)", () => {
  test("the bridge node is global-tagged", () => {
    expect(EventV2Bridge.node.tag).toBe(Node.tags.values.global)
  })

  test("hoist lifts the bridge out of the MCP-injected location subtree", () => {
    const { hoisted } = LayerNode.hoist(locationServices, Node.tags.values.global, [
      [ExternalToolSource.node, McpExternalToolSource.node],
    ])
    const names = hoisted.dependencies.map((node) => node.name)
    expect(names).toContain(EventV2Bridge.node.name)
    expect(names.some((name) => name.includes("EventV2"))).toBe(true)
  })
})
