import { beforeEach, describe, expect, mock } from "bun:test"
import { Effect, Schema } from "effect"
import { Config as ConfigV2 } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Database } from "@novaclaw/core/database/database"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import type { MCP as MCPNS } from "../../src/mcp/index"
import { testEffect } from "../lib/effect"



const connected = new Map<string, MockClient>()
const clientClosed: string[] = []
const transportClosed: string[] = []
let clientCreateCount = 0

class MockStdioTransport {
  stderr: null = null
  pid: number | null = null
  name: string
  constructor(opts: { command: string; args?: string[] }) {
    this.name = opts.args?.[0] ?? opts.command
  }
  async start() {}
  async close() {
    transportClosed.push(this.name)
  }
}

class MockClient {
  name = "<unconnected>"
  transport: MockStdioTransport | undefined
  constructor() {
    clientCreateCount++
  }
  async connect(transport: MockStdioTransport) {
    this.transport = transport
    this.name = transport.name
    await transport.start()
    connected.set(this.name, this)
  }
  setRequestHandler() {}
  setNotificationHandler() {}
  getServerCapabilities() {
    return { tools: {} }
  }
  getInstructions() {
    return undefined
  }
  async listTools() {
    return { tools: [{ name: `${this.name}-tool`, inputSchema: { type: "object" } }] }
  }
  async request(_request: unknown, schema: { parse: (value: unknown) => unknown }) {
    return schema.parse({ tools: [{ name: `${this.name}-tool`, inputSchema: { type: "object" } }] })
  }
  async close() {
    clientClosed.push(this.name)
  }
}

void mock.module("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  StdioClientTransport: MockStdioTransport,
  getDefaultEnvironment: () => ({}),
}))
void mock.module("@modelcontextprotocol/sdk/client/index.js", () => ({ Client: MockClient }))
void mock.module("@modelcontextprotocol/sdk/client/auth.js", () => ({
  UnauthorizedError: class extends Error {},
}))

beforeEach(() => {
  connected.clear()
  clientClosed.length = 0
  transportClosed.length = 0
  clientCreateCount = 0
})

const { MCP } = await import("../../src/mcp/index")

const configStores = LayerNode.compile(
  LayerNode.group([
    Database.node,
    AgentConfigStore.node,
    CatalogStore.node,
    CommandConfigStore.node,
    ReferenceConfigStore.node,
    SettingsConfigStore.node,
  ]),
)

const applyPatch = (patch: Record<string, unknown>) =>
  ConfigStoreWrite.apply(Schema.decodeUnknownSync(ConfigV2.Info)(patch)).pipe(Effect.provide(configStores))

type McpEntry = Parameters<MCPNS.Interface["add"]>[1]

const server = (name: string) => ({ type: "local" as const, command: ["mock-mcp", name] })

const it = testEffect(LayerNode.compile(MCP.node))

const statusOf = (statuses: Record<string, { status: string }>, name: string) => statuses[name]?.status

describe("B7 tier-3 — a config write reconciles MCP instead of rebuilding it", () => {
  it.instance(
    "adds the new server and leaves the untouched one connected, with the SAME client",
    () =>
      Effect.gen(function* () {
        const mcp = yield* MCP.Service
        expect(statusOf(yield* mcp.status(), "keep")).toBe("idle")
        yield* mcp.tools()
        expect(statusOf(yield* mcp.status(), "keep")).toBe("connected")
        const keepClient = (yield* mcp.clients())["keep"]
        expect(keepClient).toBeDefined()
        const createdAtBoot = clientCreateCount
        const runs = MCP.reconcileStats().run

        yield* applyPatch({ mcp: { servers: { added: server("added") } } })

        expect(MCP.reconcileStats().run).toBe(runs + 1)

        const statuses = yield* mcp.status()
        expect(statusOf(statuses, "added")).toBe("idle")
        expect(statusOf(statuses, "keep")).toBe("connected")

        expect((yield* mcp.clients())["keep"]).toBe(keepClient)
        expect(clientClosed).toEqual([])
        expect(transportClosed).toEqual([])
        expect(clientCreateCount).toBe(createdAtBoot)

        expect(Object.keys(yield* mcp.tools())).toContain("added_added-tool")
        expect(clientCreateCount).toBe(createdAtBoot + 1)
      }),
    { config: { mcp: { servers: { keep: server("keep") } } } },
  )

  it.instance(
    "DISCRIMINATOR — a server whose own entry changed IS reconnected",
    () =>
      Effect.gen(function* () {
        const mcp = yield* MCP.Service
        expect(statusOf(yield* mcp.status(), "edit")).toBe("idle")
        yield* mcp.tools()
        expect(statusOf(yield* mcp.status(), "edit")).toBe("connected")
        const first = (yield* mcp.clients())["edit"]

        yield* applyPatch({
          mcp: { servers: { edit: { type: "local", command: ["mock-mcp", "edit"], timeout: { request: 4321 } } } },
        })

        expect(statusOf(yield* mcp.status(), "edit")).toBe("connected")
        const second = (yield* mcp.clients())["edit"]
        expect(second).not.toBe(first)
        expect(clientClosed).toEqual(["edit"])
      }),
    { config: { mcp: { servers: { edit: server("edit") } } } },
  )

  it.instance(
    "a server that left the config is closed",
    () =>
      Effect.gen(function* () {
        const mcp = yield* MCP.Service
        expect(statusOf(yield* mcp.status(), "gone")).toBe("idle")
        yield* mcp.tools()
        expect(statusOf(yield* mcp.status(), "gone")).toBe("connected")

        yield* Effect.provide(
          Effect.gen(function* () {
            const settings = yield* SettingsConfigStore.Service
            yield* settings.set("mcp", { servers: {} })
          }),
          configStores,
        )
        yield* applyPatch({ mcp: {} })

        expect(clientClosed).toEqual(["gone"])
        expect(statusOf(yield* mcp.status(), "gone")).toBeUndefined()
      }),
    { config: { mcp: { servers: { gone: server("gone") } } } },
  )

  it.instance(
    "the product's OWN add path is not double-connected by the reconcile",
    () =>
      Effect.gen(function* () {
        const mcp = yield* MCP.Service
        yield* mcp.status()
        const suppressed = MCP.reconcileStats().suppressed
        const createdAtBoot = clientCreateCount

        yield* mcp.add("viaAdd", server("viaAdd"))

        expect(clientCreateCount).toBe(createdAtBoot + 1)
        expect(clientClosed).toEqual([])
        expect(MCP.reconcileStats().suppressed).toBe(suppressed + 1)
        expect(statusOf(yield* mcp.status(), "viaAdd")).toBe("connected")
      }),
    { config: { mcp: { servers: {} } } },
  )
})
