export * as McpHealthReport from "./health-context"

import { Effect, Layer } from "effect"
import { McpHealthContext } from "@novaclaw/core/mcp-health-context"
import { makeLocationNode } from "@novaclaw/core/effect/app-node"
import { Location } from "@novaclaw/core/location"
import { InstanceRef } from "@/effect/instance-ref"
import type { InstanceContext } from "@/project/instance-context"
import { MCP } from "."


const asSeamStatus = (status: MCP.Status): McpHealthContext.ServerStatus => status

export const layer = Layer.effect(
  McpHealthContext.Service,
  Effect.gen(function* () {
    const mcp = yield* MCP.Service
    const location = yield* Location.Service
    const instance = {
      directory: location.directory,
      worktree: location.directory,
      project: {},
    } as unknown as InstanceContext
    return McpHealthContext.Service.of({
      lines: () =>
        mcp.status().pipe(
          Effect.provideService(InstanceRef, instance),
          Effect.map((statuses) =>
            McpHealthContext.lines(
              Object.entries(statuses).map(([name, status]) => ({ name, status: asSeamStatus(status) })),
            ),
          ),
          Effect.catchCause((): Effect.Effect<ReadonlyArray<string>> => Effect.succeed(McpHealthContext.UNREADABLE)),
        ),
    })
  }),
)

export const node = makeLocationNode({
  service: McpHealthContext.Service,
  layer,
  deps: [MCP.node, Location.node],
})
