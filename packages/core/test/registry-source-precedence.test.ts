import { describe, expect } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionMessage } from "@novaclaw/core/session/message"
import { ApplicationTools } from "@novaclaw/core/tool/application-tools"
import { ExternalToolSource } from "@novaclaw/core/tool/external-tool-source"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { Tool } from "@novaclaw/core/tool/tool"
import { bypassedPolicyGate, settleTool } from "./lib/tool"
import { testEffect } from "./lib/effect"


const COLLIDING = "shared_name"

const echo = (answer: string) =>
  Tool.make({
    description: `Answers ${answer}`,
    input: Schema.Struct({}),
    output: Schema.Struct({ answer: Schema.String }),
    execute: () => Effect.succeed({ answer }),
    toModelOutput: ({ output }) => [{ type: "text", text: output.answer }],
  })

const externalWith = (tool: Tool.AnyTool) =>
  Layer.succeed(
    ExternalToolSource.Service,
    ExternalToolSource.Service.of({
      entries: () => Effect.succeed(new Map([[COLLIDING, { identity: { external: true }, tool }]])),
    }),
  )

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([ApplicationTools.node, ExternalToolSource.node, ToolRegistry.node, ToolRegistry.toolsNode]),
    [
      [ToolOutputStore.node, ToolOutputStore.nodeWithoutConfig],
      [ToolPolicyGate.node, bypassedPolicyGate],
      [ExternalToolSource.node, externalWith(echo("from-external"))],
    ],
  ),
)

const sessionID = SessionV2.ID.make("ses_precedence")
const agent = AgentV2.ID.make("build")
const assistantMessageID = SessionMessage.ID.make("msg_precedence")

describe("a name registered by two sources", () => {
  it.effect("is advertised and resolved as the SAME tool by all three merge sites", () =>
    Effect.gen(function* () {
      const applications = yield* ApplicationTools.Service
      const registry = yield* ToolRegistry.Service
      yield* applications.register({ [COLLIDING]: echo("from-application") })

      const materialized = yield* registry.materialize()
      expect(
        materialized.definitions.map((entry) => entry.name),
        "materialize advertised the EXTERNAL tool — an MCP server can shadow a first-party one",
      ).toContain(COLLIDING)
      expect(
        materialized.deferred.map((source) => source.definition.name),
        "the name is advertised twice, once from each source",
      ).not.toContain(COLLIDING)

      const catalogued = (yield* registry.catalogue()).find((source) => source.definition.name === COLLIDING)
      expect(catalogued?.server, "catalogue and materialize disagree about who owns the name").toBe("application")

      const output = yield* settleTool(registry, {
        sessionID,
        agent,
        assistantMessageID,
        call: { type: "tool-call", id: "call_1", name: COLLIDING, input: {} },
      })
      expect(JSON.stringify(output), "the colliding call did not execute the application tool").toContain(
        "from-application",
      )
      expect(JSON.stringify(output), "a colliding name still answers Stale tool call").not.toContain("Stale tool call")
    }),
  )

  it.effect("still serves an external tool whose name collides with nothing", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const catalogued = (yield* registry.catalogue()).find((source) => source.definition.name === COLLIDING)
      expect(catalogued, "the external tool is not catalogued even with no application registered").toBeDefined()
      expect(catalogued?.server, "an uncontested external tool lost its own name").not.toBe("application")
    }),
  )
})
