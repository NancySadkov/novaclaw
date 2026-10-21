export * as McpHealthContext from "./mcp-health-context"

import { Context, Effect, Layer } from "effect"
import { makeLocationNode } from "./effect/app-node"

export interface Interface {
  readonly lines: () => Effect.Effect<ReadonlyArray<string>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/McpHealthContext") {}


export type ServerStatus =
  | { readonly status: "connected" }
  | { readonly status: "idle" }
  | { readonly status: "disabled" }
  | { readonly status: "needs_auth" }
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "needs_client_registration"; readonly error: string }

export interface ServerHealth {
  readonly name: string
  readonly status: ServerStatus
}

const MAX_ERROR = 160

export const oneLine = (value: string): string => {
  const flat = value.replace(/\s+/g, " ").trim()
  return flat.length > MAX_ERROR ? `${flat.slice(0, MAX_ERROR)}…` : flat
}

export const REPAIR_LINE =
  "Do not offer capabilities that depend on the MCP server(s) above; their tools are not loaded in " +
  "this session. Each one's configuration is at mcp.servers.<name> in this instance's settings and " +
  "can be repaired there."

export const UNREADABLE = ["MCP server health could not be read for this session."] as const

export const lines = (servers: ReadonlyArray<ServerHealth>): ReadonlyArray<string> => {
  const result: string[] = []
  for (const { name, status } of [...servers].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (status.status === "connected" || status.status === "idle" || status.status === "disabled") continue
    if (status.status === "needs_auth") {
      result.push(`MCP server "${name}" is configured but not signed in, so its tools are unavailable this session.`)
      continue
    }
    const detail = oneLine(status.error) || "the server reported no reason"
    result.push(
      `MCP server "${name}" is configured but unavailable this session: ` +
        `${/[.!?…]$/.test(detail) ? detail : `${detail}.`}`,
    )
  }
  if (result.length > 0) result.push(REPAIR_LINE)
  return result
}

export const layer = Layer.succeed(Service, Service.of({ lines: () => Effect.succeed([]) }))

export const node = makeLocationNode({ service: Service, layer, deps: [] })
