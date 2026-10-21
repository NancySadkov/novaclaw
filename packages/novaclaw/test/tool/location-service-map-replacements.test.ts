import { describe, expect, test } from "bun:test"
import { ServerLocationServiceMap } from "@/location-service-map"
import { ExternalCommandSource } from "@novaclaw/core/command/external-command-source"
import { ExternalToolSource } from "@novaclaw/core/tool/external-tool-source"
import { LocalModelManager } from "@novaclaw/core/local-model-manager"
import { McpHealthContext } from "@novaclaw/core/mcp-health-context"
import { ResourcePressureContext } from "@novaclaw/core/resource-pressure-context"
import { CapabilityServiceWorker } from "@novaclaw/core/capability-service-worker"

describe("ServerLocationServiceMap.replacements", () => {
  const source = (node: unknown) => ServerLocationServiceMap.replacements.some(([from]) => from === node)

  test("MCP health reporting is wired, or a broken MCP server is invisible to the model again", () => {
    expect(source(McpHealthContext.node)).toBe(true)
  })

  test.each([
    ["ExternalToolSource (MCP + plugin tools)", ExternalToolSource.node],
    ["ExternalCommandSource (MCP prompts as slash commands)", ExternalCommandSource.node],
    ["ResourcePressureContext (host headroom for admission, status and Nudges)", ResourcePressureContext.node],
    ["CapabilityServiceWorker (governed MCP lifecycle)", CapabilityServiceWorker.node],
    ["LocalModelManager (the local model runtime)", LocalModelManager.node],
  ])("%s is wired", (_label, node) => {
    expect(source(node)).toBe(true)
  })

  test("no core node is replaced twice — a duplicate row makes the winner an ordering accident", () => {
    const sources = ServerLocationServiceMap.replacements.map(([from]) => from)
    expect(new Set(sources).size).toBe(sources.length)
  })
})
