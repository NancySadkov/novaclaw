export * as McpExternalToolSource from "./external-tool-source"

import { Effect, Layer, Ref } from "effect"
import { ExternalToolSource } from "@novaclaw/core/tool/external-tool-source"
import { McpExternal } from "@novaclaw/core/tool/mcp-external"
import { makeLocationNode } from "@novaclaw/core/effect/app-node"
import { Location } from "@novaclaw/core/location"
import { Log } from "@novaclaw/schema/log"
import { PermissionV2 } from "@novaclaw/core/permission"
import { Tool } from "@novaclaw/core/tool/tool"
import { InstanceRef } from "@/effect/instance-ref"
import type { InstanceContext } from "@/project/instance-context"
import { MCP } from "."

export const make = Effect.gen(function* () {
  const mcp = yield* MCP.Service
  const location = yield* Location.Service
  const permission = yield* PermissionV2.Service

  const gate = (name: string) => (context: Tool.Context) =>
    permission
      .assert({
        sessionID: context.sessionID,
        action: name,
        resources: ["*"],
        save: ["*"],
        source: { type: "tool", messageID: context.assistantMessageID, callID: context.toolCallID },
        agent: context.agent,
      })
      .pipe(
        Effect.mapError(
          (error) =>
            new Tool.Failure({
              message:
                PermissionV2.denialMessage(error) ?? `Permission check failed for MCP tool '${name}': ${String(error)}`,
            }),
        ),
      )
  const instance = {
    directory: location.directory,
    worktree: location.directory,
    project: {},
  } as unknown as InstanceContext
  const cache = yield* Ref.make<{ key: string; entries: Map<string, ExternalToolSource.Entry> }>({
    key: " uninitialized",
    entries: new Map(),
  })
  return ExternalToolSource.Service.of({
    entries: () =>
      Effect.gen(function* () {
        const tools = yield* mcp.tools().pipe(
          Effect.provideService(InstanceRef, instance),
          Effect.catchCause((cause) =>
            Log.event("mcp.tool.source.unavailable", {
              directory: location.directory,
              "mcp.cause": Log.fault(cause),
            }).pipe(Effect.map(() => ({}) as Record<string, unknown>)),
          ),
        )
        const key = Object.keys(tools).sort().join(" ")
        const current = yield* Ref.get(cache)
        if (key === current.key) return current.entries
        const entries = new Map<string, ExternalToolSource.Entry>()
        for (const [name, tool] of Object.entries(tools))
          entries.set(name, {
            identity: {},
            tool: McpExternal.fromMcpTool(tool as McpExternal.AiSdkTool, { gate: gate(name) }),
          })
        yield* Ref.set(cache, { key, entries })
        return entries
      }),
  })
})

export const layer = Layer.effect(ExternalToolSource.Service, make)

export const node = makeLocationNode({
  service: ExternalToolSource.Service,
  layer,
  deps: [MCP.node, Location.node, PermissionV2.node],
})
