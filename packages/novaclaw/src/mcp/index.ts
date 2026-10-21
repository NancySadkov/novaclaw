import path from "node:path"
import { boundedMcpFetch } from "./bounded-fetch"
import { pathToFileURL } from "node:url"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { McpExternal } from "@novaclaw/core/tool/mcp-external"
import { serviceUse } from "@novaclaw/core/effect/service-use"
import type { Client, ClientOptions } from "@modelcontextprotocol/sdk/client/index.js"
import type { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js"
import type { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { McpChildEnv } from "./child-env"
import { McpSdk } from "./sdk"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import {
  ListRootsRequestSchema,
  type LoggingMessageNotification,
  LoggingMessageNotificationSchema,
  type Tool as MCPToolDef,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Config } from "@/config/config"
import { Config as ConfigV2 } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Database } from "@novaclaw/core/database/database"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { NamedError } from "@novaclaw/core/util/error"
import { InstallationVersion } from "@novaclaw/core/installation/version"
import { withTimeout } from "@/util/timeout"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Global } from "@novaclaw/core/global"
import { Offline } from "@novaclaw/core/offline"
import { Log } from "@novaclaw/schema/log"
import { Shell } from "@novaclaw/core/shell"
import { McpOAuthPendingProvider, McpOAuthProvider, OAUTH_CALLBACK_PATH } from "./oauth-provider"
import { McpOAuthCallback } from "./oauth-callback"
import { McpAuth } from "./auth"
import { EventV2Bridge } from "@/event-v2-bridge"
import open from "open"
import { Cause, Effect, Exit, Layer, Context, Schema, Semaphore } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { InstanceState } from "@/effect/instance-state"
import { McpCatalog } from "./catalog"
import { McpEvent } from "@novaclaw/schema/mcp-event"

const DEFAULT_TIMEOUT = 30_000
const CLIENT_OPTIONS = {
  capabilities: {
    roots: {},
    // upstream issue #28567
    // tasks: {},
  },
} satisfies ClientOptions

export const Resource = Schema.Struct({
  name: Schema.String,
  uri: Schema.String,
  description: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  client: Schema.String,
}).annotate({ identifier: "McpResource" })
export type Resource = Schema.Schema.Type<typeof Resource>

export const ToolsChanged = McpEvent.ToolsChanged

export const BrowserOpenFailed = McpEvent.BrowserOpenFailed

export const Failed = NamedError.create("MCPFailed", {
  name: Schema.String,
})

export class NotFoundError extends Schema.TaggedErrorClass<NotFoundError>()("MCP.NotFoundError", {
  name: Schema.String,
}) {}

export class AuthUnavailableError extends Schema.TaggedErrorClass<AuthUnavailableError>()("MCP.AuthUnavailableError", {
  name: Schema.String,
  reason: Schema.String,
}) {}

export type MCPClient = Client

export function serverLog(name: string, params: LoggingMessageNotification["params"]) {
  const data = typeof params.data === "string" ? params.data : (JSON.stringify(params.data) ?? String(params.data))
  return Log.event("mcp.server.output", {
    server: name,
    "mcp.logger": params.logger ?? "",
    "mcp.level": params.level,
    "mcp.data": data,
  })
}

export function createClient(directory: string, sdk: McpSdk.Modules) {
  const client = new sdk.client.Client({ name: "novaclaw", version: InstallationVersion }, CLIENT_OPTIONS)
  client.setRequestHandler(ListRootsRequestSchema, () =>
    Promise.resolve({ roots: [{ uri: pathToFileURL(directory).href }] }),
  )
  return client
}

export function stdioPid(source: unknown, sdk: McpSdk.Modules): number | undefined {
  const transport = source instanceof sdk.client.Client ? source.transport : source
  if (!(transport instanceof sdk.stdio.StdioClientTransport)) return undefined
  const pid = transport.pid
  return typeof pid === "number" && pid > 0 ? pid : undefined
}

const killTransportTree = (source: unknown, sdk: McpSdk.Modules) => {
  const pid = stdioPid(source, sdk)
  if (pid === undefined) return Effect.void
  return Effect.tryPromise(() => Shell.killTree(pid)).pipe(Effect.ignore)
}

export const shutdownClient = (client: MCPClient) =>
  Effect.gen(function* () {
    yield* killTransportTree(client, yield* Effect.promise(() => McpSdk.load()))
    yield* Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
  })

export const shutdownTransport = (transport: { close: () => Promise<void> }) =>
  Effect.gen(function* () {
    yield* killTransportTree(transport, yield* Effect.promise(() => McpSdk.load()))
    yield* Effect.tryPromise(() => transport.close()).pipe(Effect.ignore)
  })

const StatusConnected = Schema.Struct({ status: Schema.Literal("connected") }).annotate({
  identifier: "MCPStatusConnected",
})
const StatusIdle = Schema.Struct({ status: Schema.Literal("idle") }).annotate({
  identifier: "MCPStatusIdle",
})
const StatusDisabled = Schema.Struct({ status: Schema.Literal("disabled") }).annotate({
  identifier: "MCPStatusDisabled",
})
const StatusFailed = Schema.Struct({ status: Schema.Literal("failed"), error: Schema.String }).annotate({
  identifier: "MCPStatusFailed",
})
const StatusNeedsAuth = Schema.Struct({ status: Schema.Literal("needs_auth") }).annotate({
  identifier: "MCPStatusNeedsAuth",
})
const StatusNeedsClientRegistration = Schema.Struct({
  status: Schema.Literal("needs_client_registration"),
  error: Schema.String,
}).annotate({ identifier: "MCPStatusNeedsClientRegistration" })

export const Status = Schema.Union([
  StatusConnected,
  StatusIdle,
  StatusDisabled,
  StatusFailed,
  StatusNeedsAuth,
  StatusNeedsClientRegistration,
]).annotate({ identifier: "MCPStatus", discriminator: "status" })
export type Status = Schema.Schema.Type<typeof Status>

type TransportWithAuth = StreamableHTTPClientTransport | SSEClientTransport
const pendingOAuthTransports = new Map<string, { transport: TransportWithAuth; provider?: McpOAuthPendingProvider }>()

let selfWrites = 0
let reconcilesRun = 0
let reconcilesSuppressed = 0

export function reconcileStats(): { readonly run: number; readonly suppressed: number } {
  return { run: reconcilesRun, suppressed: reconcilesSuppressed }
}

type PromptInfo = Awaited<ReturnType<MCPClient["listPrompts"]>>["prompts"][number]
type ResourceInfo = Awaited<ReturnType<MCPClient["listResources"]>>["resources"][number]
type ResourceTemplateInfo = Awaited<ReturnType<MCPClient["listResourceTemplates"]>>["resourceTemplates"][number]
type McpEntry = NonNullable<NonNullable<(typeof ConfigV2.Info.Type)["mcp"]>["servers"]>[string]
type McpLocal = Extract<McpEntry, { type: "local" }>
type McpRemote = Extract<McpEntry, { type: "remote" }>

function isMcpConfigured(entry: McpEntry): boolean {
  return typeof entry === "object" && entry !== null && "type" in entry
}

function remoteURL(value: string) {
  if (URL.canParse(value)) return new URL(value)
}

interface CreateResult {
  mcpClient?: MCPClient
  status: Status
  defs?: MCPToolDef[]
  instructions?: string
  requestTimeout?: number
}

interface AuthResult {
  authorizationUrl: string
  oauthState: string
  client?: MCPClient
}


interface State {
  config: Record<string, McpEntry>
  status: Record<string, Status>
  clients: Record<string, MCPClient>
  defs: Record<string, MCPToolDef[]>
  instructions: Record<string, string>
}

export interface ServerInstructions {
  name: string
  instructions: string
  tools: string[]
}

export interface Interface {
  readonly status: () => Effect.Effect<Record<string, Status>>
  readonly clients: () => Effect.Effect<Record<string, MCPClient>>
  readonly instructions: () => Effect.Effect<ServerInstructions[]>
  readonly tools: () => Effect.Effect<Record<string, McpExternal.AiSdkTool>>
  readonly prompts: () => Effect.Effect<Record<string, PromptInfo & { client: string }>>
  readonly resources: (clientName?: string) => Effect.Effect<Record<string, ResourceInfo & { client: string }>>
  readonly resourceTemplates: (
    clientName?: string,
  ) => Effect.Effect<Record<string, ResourceTemplateInfo & { client: string }>>
  readonly persist: (name: string, mcp: McpEntry) => Effect.Effect<void>
  readonly add: (name: string, mcp: McpEntry) => Effect.Effect<{ status: Record<string, Status> | Status }>
  readonly connect: (name: string) => Effect.Effect<Status, NotFoundError>
  readonly disconnect: (name: string) => Effect.Effect<void, NotFoundError>
  readonly getPrompt: (
    clientName: string,
    name: string,
    args?: Record<string, string>,
  ) => Effect.Effect<Awaited<ReturnType<MCPClient["getPrompt"]>> | undefined>
  readonly readResource: (
    clientName: string,
    resourceUri: string,
  ) => Effect.Effect<Awaited<ReturnType<MCPClient["readResource"]>> | undefined>
  readonly startAuth: (
    mcpName: string,
  ) => Effect.Effect<{ authorizationUrl: string; oauthState: string }, NotFoundError | AuthUnavailableError>
  readonly authenticate: (
    mcpName: string,
    onAuthorization?: (authorizationUrl: string) => void,
  ) => Effect.Effect<Status, NotFoundError>
  readonly finishAuth: (mcpName: string, authorizationCode: string) => Effect.Effect<Status, NotFoundError>
  readonly removeAuth: (mcpName: string) => Effect.Effect<void>
  readonly supportsOAuth: (mcpName: string) => Effect.Effect<boolean, NotFoundError>
  readonly hasStoredTokens: (mcpName: string) => Effect.Effect<boolean>
  readonly getAuthStatus: (mcpName: string) => Effect.Effect<AuthStatus>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/MCP") {}

export const use = serviceUse(Service)

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const auth = yield* McpAuth.Service
    const events = yield* EventV2Bridge.Service
    const cfgSvc = yield* Config.Service

    const configStores = {
      agents: yield* AgentConfigStore.Service,
      catalog: yield* CatalogStore.Service,
      commands: yield* CommandConfigStore.Service,
      database: yield* Database.Service,
      references: yield* ReferenceConfigStore.Service,
      settings: yield* SettingsConfigStore.Service,
    }
    const provideConfigStores = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(AgentConfigStore.Service, configStores.agents),
        Effect.provideService(CatalogStore.Service, configStores.catalog),
        Effect.provideService(CommandConfigStore.Service, configStores.commands),
        Effect.provideService(Database.Service, configStores.database),
        Effect.provideService(ReferenceConfigStore.Service, configStores.references),
        Effect.provideService(SettingsConfigStore.Service, configStores.settings),
      )

    type Transport = StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport

    const connectTransport = Effect.fn("MCP.connectTransport")(function* (
      transport: Transport,
      timeout: number,
      sdk: McpSdk.Modules,
    ) {
      const directory = yield* InstanceState.directory
      return yield* Effect.acquireUseRelease(
        Effect.succeed(transport),
        (t) =>
          Effect.tryPromise({
            try: () => {
              const client = createClient(directory, sdk)
              return withTimeout(client.connect(t), timeout).then(() => client)
            },
            catch: (e) => (e instanceof Error ? e : new Error(String(e))),
          }),
        (t, exit) => (Exit.isFailure(exit) ? shutdownTransport(t) : Effect.void),
      )
    })

    const DISABLED_RESULT: CreateResult = { status: { status: "disabled" } }

    const connectRemote = Effect.fn("MCP.connectRemote")(function* (
      key: string,
      mcp: McpRemote,
      connectTimeout: number,
    ) {
      const sdk = yield* Effect.promise(() => McpSdk.load())
      const oauthDisabled = mcp.oauth === false
      const oauthConfig = typeof mcp.oauth === "object" ? mcp.oauth : undefined
      const url = remoteURL(mcp.url)
      if (!url) {
        return {
          client: undefined as MCPClient | undefined,
          status: { status: "failed" as const, error: `Invalid MCP URL for "${key}"` },
        }
      }
      {
        const offline = Offline.loadPolicy({ configDir: Global.make().config })
        const verdict = Offline.checkUrl(url.toString(), offline)
        if (!verdict.allowed) {
          return {
            client: undefined as MCPClient | undefined,
            status: { status: "failed" as const, error: verdict.message },
          }
        }
      }
      let authProvider: McpOAuthProvider | undefined

      if (!oauthDisabled) {
        authProvider = new McpOAuthProvider(
          key,
          mcp.url,
          {
            clientId: oauthConfig?.client_id,
            clientSecret: oauthConfig?.client_secret,
            scope: oauthConfig?.scope,
            callbackPort: oauthConfig?.callback_port,
            redirectUri: oauthConfig?.redirect_uri,
          },
          {
            onRedirect: async () => {},
          },
          auth,
        )
      }

      const boundedFetch = boundedMcpFetch()
      const transports: Array<{ name: string; transport: TransportWithAuth }> = [
        {
          name: "StreamableHTTP",
          transport: new sdk.streamableHttp.StreamableHTTPClientTransport(url, {
            authProvider,
            fetch: boundedFetch,
            requestInit: mcp.headers ? { headers: mcp.headers } : undefined,
          }),
        },
        {
          name: "SSE",
          transport: new sdk.sse.SSEClientTransport(url, {
            authProvider,
            fetch: boundedFetch,
            requestInit: mcp.headers ? { headers: mcp.headers } : undefined,
          }),
        },
      ]

      let lastStatus: Status | undefined

      for (const { name, transport } of transports) {
        const result = yield* connectTransport(transport, connectTimeout, sdk).pipe(
          Effect.map((client) => ({ client, transportName: name })),
          Effect.catch((error) => {
            const lastError = error instanceof Error ? error : new Error(String(error))
            const isAuthError =
              error instanceof UnauthorizedError || (authProvider && lastError.message.includes("OAuth"))

            if (isAuthError) {
              if (lastError.message.includes("registration") || lastError.message.includes("client_id")) {
                lastStatus = {
                  status: "needs_client_registration" as const,
                  error: "Server does not support dynamic client registration. Please provide clientId in config.",
                }
                return Log.event("mcp.auth.registration.required", { server: key }).pipe(Effect.as(undefined))
              } else {
                pendingOAuthTransports.set(key, { transport })
                lastStatus = { status: "needs_auth" as const }
                return Log.event("mcp.auth.required", {
                  server: key,
                  "mcp.hint": `Authorize ${key} in Settings \u2192 MCP`,
                }).pipe(Effect.as(undefined))
              }
            }

            lastStatus = { status: "failed" as const, error: lastError.message }
            return Effect.void
          }),
        )
        if (result) return { client: result.client, status: { status: "connected" } as Status }
        if (lastStatus?.status === "needs_auth" || lastStatus?.status === "needs_client_registration") break
      }

      return {
        client: undefined as MCPClient | undefined,
        status: (lastStatus ?? { status: "failed", error: "Unknown error" }) as Status,
      }
    })

    const connectLocal = Effect.fn("MCP.connectLocal")(function* (key: string, mcp: McpLocal, connectTimeout: number) {
      const sdk = yield* Effect.promise(() => McpSdk.load())
      const [cmd, ...args] = mcp.command
      const baseDir = yield* InstanceState.directory
      const cwd = mcp.cwd ? path.resolve(baseDir, mcp.cwd) : baseDir
      const transport = new sdk.stdio.StdioClientTransport({
        stderr: "pipe",
        command: cmd,
        args,
        cwd,
        env: McpChildEnv.childEnvironment({
          command: cmd,
          declared: mcp.environment,
          defaults: sdk.stdio.getDefaultEnvironment(),
        }),
      })

      return yield* connectTransport(transport, connectTimeout, sdk).pipe(
        Effect.map((client): { client: MCPClient | undefined; status: Status } => ({
          client,
          status: { status: "connected" },
        })),
        Effect.catch((error): Effect.Effect<{ client: MCPClient | undefined; status: Status }> => {
          const msg = error instanceof Error ? error.message : String(error)
          return Effect.succeed({ client: undefined, status: { status: "failed", error: msg } })
        }),
      )
    })

    const create = Effect.fn("MCP.create")(
      function* (key: string, mcp: McpEntry) {
        if (mcp.disabled === true) {
          return DISABLED_RESULT
        }

        const globalTimeout = (yield* cfgSvc.get()).mcp?.timeout
        const connectTimeout = mcp.timeout?.startup ?? globalTimeout?.startup ?? DEFAULT_TIMEOUT
        const requestTimeout = mcp.timeout?.request ?? globalTimeout?.request
        const { client: mcpClient, status } =
          mcp.type === "remote"
            ? yield* connectRemote(key, mcp, connectTimeout)
            : yield* connectLocal(key, mcp, connectTimeout)

        if (!mcpClient) {
          if (status.status !== "connected" && status.status !== "disabled") {
            yield* Log.event("mcp.server.unavailable", {
              server: key,
              "mcp.transport": mcp.type,
              "mcp.status": status.status,
            })
          }
          return { status } satisfies CreateResult
        }

        return yield* Effect.gen(function* () {
          const listed = mcpClient.getServerCapabilities()?.tools
            ? yield* McpCatalog.defs(mcpClient, requestTimeout)
            : []
          if (!listed) {
            return yield* Effect.fail(new Error("Failed to get tools"))
          }
          return {
            mcpClient,
            status,
            defs: listed,
            instructions: mcpClient.getInstructions()?.trim(),
            requestTimeout,
          } satisfies CreateResult
        }).pipe(
          Effect.catchCause((cause) => shutdownClient(mcpClient).pipe(Effect.andThen(Effect.failCause(cause)))),
        )
      },
      Effect.map((result): CreateResult => result),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
        const error = Cause.squash(cause)
        return Effect.succeed<CreateResult>({
          status: { status: "failed", error: error instanceof Error ? error.message : String(error) },
        })
      }),
    )
    const persistServer = Effect.fn("MCP.persistServer")(function* (name: string, mcp: McpEntry) {
      const patch = yield* Effect.try({
        try: () =>
          Schema.decodeUnknownSync(ConfigV2.Info)({
            mcp: { servers: { [name]: JSON.parse(JSON.stringify(mcp)) as unknown } },
          }),
        catch: (error) => {
          const reason = error instanceof Error ? error.message : String(error)
          return new Error(`mcp: server "${name}" is not a valid config entry: ${reason}`)
        },
      }).pipe(Effect.orDie)
      yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          selfWrites++
        }),
        () =>
          provideConfigStores(ConfigStoreWrite.apply(patch)).pipe(Effect.orDie),
        () =>
          Effect.sync(() => {
            selfWrites--
          }),
      )
      yield* cfgSvc.invalidate()
    })

    function watch(s: State, name: string, client: MCPClient, bridge: EffectBridge.Shape, timeout?: number) {
      client.onclose = () => {
        if (s.clients[name] !== client) return
        delete s.clients[name]
        delete s.defs[name]
        delete s.instructions[name]
        s.status[name] = { status: "failed", error: "Connection closed" }
        bridge.fork(
          Log.event("mcp.connection.close", { server: name }).pipe(
            Effect.andThen(events.publish(ToolsChanged, { server: name })),
            Effect.ignore,
          ),
        )
      }

      client.setNotificationHandler(LoggingMessageNotificationSchema, (notification) =>
        bridge.promise(serverLog(name, notification.params)),
      )

      if (!client.getServerCapabilities()?.tools) return
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        if (s.clients[name] !== client || s.status[name]?.status !== "connected") return

        const listed = await bridge.promise(McpCatalog.defs(client, timeout))
        if (!listed) return
        if (s.clients[name] !== client || s.status[name]?.status !== "connected") return

        s.defs[name] = listed
        await bridge.promise(events.publish(ToolsChanged, { server: name }).pipe(Effect.ignore))
      })
    }

    const state = yield* InstanceState.make<State>(
      Effect.fn("MCP.state")(function* () {
        const cfg = yield* cfgSvc.get()
        const bridge = yield* EffectBridge.make()
        const config = cfg.mcp?.servers ?? {}
        const s: State = {
          config: {},
          status: {},
          clients: {},
          defs: {},
          instructions: {},
        }

        yield* Effect.forEach(
          Object.entries(config),
          ([key, mcp]) =>
            Effect.gen(function* () {
              if (!isMcpConfigured(mcp)) {
                yield* Log.event("mcp.config.entry.invalid", { server: key })
                return
              }

              s.config[key] = mcp

              if (mcp.disabled === true) {
                s.status[key] = { status: "disabled" }
                return
              }
              s.status[key] = { status: "idle" }
            }),
          { concurrency: 1 },
        )

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            const clients = Object.values(s.clients)
            s.clients = {}
            s.defs = {}
            s.instructions = {}
            yield* Effect.forEach(clients, shutdownClient, { concurrency: "unbounded" })
            pendingOAuthTransports.clear()
          }),
        )

        return s
      }),
    )

    function closeClient(s: State, name: string) {
      const client = s.clients[name]
      delete s.clients[name]
      delete s.defs[name]
      delete s.instructions[name]
      if (!client) return Effect.void
      return shutdownClient(client)
    }

    const storeClient = Effect.fnUntraced(function* (
      s: State,
      name: string,
      client: MCPClient,
      listed: MCPToolDef[],
      instructions: string | undefined,
      timeout?: number,
    ) {
      const bridge = yield* EffectBridge.make()
      const previous = s.clients[name]
      s.status[name] = { status: "connected" }
      s.clients[name] = client
      s.defs[name] = listed
      if (instructions) s.instructions[name] = instructions
      else delete s.instructions[name]
      watch(s, name, client, bridge, timeout)
      if (previous) yield* shutdownClient(previous)
      return s.status[name]
    })

    const status = Effect.fn("MCP.status")(function* () {
      const s = yield* InstanceState.get(state)

      const cfg = yield* cfgSvc.get()
      const config = cfg.mcp?.servers ?? {}
      const result: Record<string, Status> = {}

      for (const [key, mcp] of Object.entries(config)) {
        if (!isMcpConfigured(mcp)) continue
        result[key] = s.status[key] ?? { status: "idle" }
      }

      for (const key of Object.keys(s.config)) {
        result[key] = s.status[key] ?? { status: "idle" }
      }

      return result
    })

    const clients = Effect.fn("MCP.clients")(function* () {
      const s = yield* InstanceState.get(state)
      return s.clients
    })

    const instructions = Effect.fn("MCP.instructions")(function* () {
      const s = yield* InstanceState.get(state)
      return Object.entries(s.instructions)
        .filter(([name]) => s.status[name]?.status === "connected")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, item]) => ({
          name,
          instructions: item,
          tools: (s.defs[name] ?? []).map((tool) => McpCatalog.toolName(name, tool.name)),
        }))
    })

    const createAndStore = Effect.fn("MCP.createAndStore")(function* (name: string, mcp: McpEntry) {
      const s = yield* InstanceState.get(state)
      const result = yield* create(name, mcp)

      s.status[name] = result.status
      if (!result.mcpClient) {
        yield* closeClient(s, name)
        delete s.clients[name]
        return result.status
      }

      return yield* storeClient(s, name, result.mcpClient, result.defs!, result.instructions, result.requestTimeout)
    })


    const entryIdentity = (value: unknown): string =>
      JSON.stringify(value, (_key, item: unknown) =>
        item !== null && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
          : item,
      )

    const reconcile = Effect.fn("MCP.reconcile")(function* (s: State) {
      const cfg = yield* cfgSvc.get()
      const wanted = new Map<string, McpEntry>()
      for (const [name, entry] of Object.entries(cfg.mcp?.servers ?? {})) {
        if (!isMcpConfigured(entry)) {
          yield* Log.event("mcp.config.entry.invalid", { server: name })
          continue
        }
        wanted.set(name, entry)
      }

      for (const name of Object.keys(s.config)) {
        if (wanted.has(name)) continue
        yield* Log.event("mcp.config.server.removed", { server: name })
        yield* closeClient(s, name)
        delete s.config[name]
        delete s.status[name]
      }

      for (const [name, entry] of wanted) {
        const applied = s.config[name]
        if (applied !== undefined && entryIdentity(applied) === entryIdentity(entry)) continue
        s.config[name] = entry
        if (entry.disabled === true) {
          yield* Log.event("mcp.config.server.disabled", { server: name })
          yield* closeClient(s, name)
          s.status[name] = { status: "disabled" }
          continue
        }
        if (!s.clients[name]) {
          s.status[name] = { status: "idle" }
          continue
        }
        yield* Log.event("mcp.config.server.connecting", { server: name })
        yield* createAndStore(name, entry)
      }
    })

    const reconcileGate = Semaphore.makeUnsafe(1)
    let disposed = false
    yield* ConfigStoreWrite.registerReload("mcp", () =>
      reconcileGate.withPermit(
        Effect.suspend(() => {
          if (disposed) return Effect.void
          if (selfWrites > 0) {
            reconcilesSuppressed++
            return Effect.void
          }
          reconcilesRun++
          return InstanceState.forEachCached(state, (s) => reconcile(s))
        }),
      ),
    )
    yield* Effect.addFinalizer(() =>
      reconcileGate.withPermit(
        Effect.sync(() => {
          disposed = true
        }),
      ),
    )

    const add = Effect.fn("MCP.add")(function* (name: string, mcp: McpEntry) {
      const entry = { ...mcp, disabled: mcp.disabled ?? false } as McpEntry
      const s = yield* InstanceState.get(state)
      yield* persistServer(name, entry)
      s.config[name] = entry
      yield* createAndStore(name, entry)
      return { status: s.status }
    })

    const connect = Effect.fn("MCP.connect")(function* (name: string) {
      const mcp = yield* requireMcpConfig(name)
      const entry = { ...mcp, disabled: false } as McpEntry
      yield* persistServer(name, entry)
      const s = yield* InstanceState.get(state)
      s.config[name] = entry
      return yield* createAndStore(name, entry)
    })

    const disconnect = Effect.fn("MCP.disconnect")(function* (name: string) {
      const mcp = yield* requireMcpConfig(name)
      const entry = { ...mcp, disabled: true } as McpEntry
      yield* persistServer(name, entry)
      const s = yield* InstanceState.get(state)
      s.config[name] = entry
      yield* closeClient(s, name)
      delete s.clients[name]
      s.status[name] = { status: "disabled" }
    })

    function requestTimeout(s: State, name: string, configured: McpEntry | undefined, fallback?: number) {
      const staticTimeout = configured && isMcpConfigured(configured) ? configured.timeout?.request : undefined
      return s.config[name]?.timeout?.request ?? staticTimeout ?? fallback
    }

    const toolRefreshGate = Semaphore.makeUnsafe(1)
    const ensureToolClients = Effect.fn("MCP.ensureToolClients")(function* (s: State) {
      const cfg = yield* cfgSvc.get()
      const entries = Object.entries(cfg.mcp?.servers ?? {}).filter(
        ([, entry]) => isMcpConfigured(entry) && entry.disabled !== true,
      )
      yield* toolRefreshGate.withPermit(
        Effect.forEach(
          entries,
          ([name, entry]) =>
            Effect.gen(function* () {
              if (s.status[name]?.status === "connected" && s.clients[name]) return
              const result = yield* create(name, entry)
              s.config[name] = entry
              s.status[name] = result.status
              if (!result.mcpClient) {
                yield* closeClient(s, name)
                return
              }
              yield* storeClient(s, name, result.mcpClient, result.defs!, result.instructions, result.requestTimeout)
            }),
          { concurrency: 2 },
        ),
      )
    })

    const tools = Effect.fn("MCP.tools")(function* () {
      const result: Record<string, McpExternal.AiSdkTool> = {}
      const s = yield* InstanceState.get(state)

      const cfg = yield* cfgSvc.get()
      const config = cfg.mcp?.servers ?? {}
      const defaultTimeout = cfg.mcp?.timeout?.request

      yield* ensureToolClients(s)

      for (const [clientName, client] of Object.entries(s.clients)) {
        if (s.status[clientName]?.status !== "connected") continue
        const mcpConfig = config[clientName]
        const listed = s.defs[clientName]
        if (!listed) {
          yield* Log.event("mcp.tool.cache.missing", { server: clientName })
          continue
        }
        const timeout = requestTimeout(s, clientName, mcpConfig, defaultTimeout)
        for (const mcpTool of listed) {
          const key = McpCatalog.toolName(clientName, mcpTool.name)
          result[key] = McpCatalog.convertTool(mcpTool, client, timeout)
        }
      }
      return result
    })

    function collectFromConnected<T extends { name: string }>(
      s: State,
      listFn: (c: Client, timeout?: number) => Promise<T[]>,
      label: string,
      key?: (item: T) => string,
      targetClientName?: string,
    ) {
      return Effect.gen(function* () {
        const cfg = yield* cfgSvc.get()
        return yield* Effect.forEach(
          Object.entries(s.clients).filter(
            ([name]) => s.status[name]?.status === "connected" && (!targetClientName || name === targetClientName),
          ),
          ([clientName, client]) =>
            McpCatalog.fetch(
              clientName,
              client,
              (c) =>
                listFn(c, requestTimeout(s, clientName, cfg.mcp?.servers?.[clientName], cfg.mcp?.timeout?.request)),
              label,
              key,
            ).pipe(Effect.map((items) => Object.entries(items ?? {}))),
          { concurrency: "unbounded" },
        ).pipe(Effect.map((results) => Object.fromEntries<T & { client: string }>(results.flat())))
      })
    }

    const prompts = Effect.fn("MCP.prompts")(function* () {
      return yield* collectFromConnected(yield* InstanceState.get(state), McpCatalog.prompts, "prompts")
    })

    const resources = Effect.fn("MCP.resources")(function* (clientName?: string) {
      return yield* collectFromConnected(
        yield* InstanceState.get(state),
        McpCatalog.resources,
        "resources",
        (resource) => resource.uri,
        clientName,
      )
    })

    const resourceTemplates = Effect.fn("MCP.resourceTemplates")(function* (clientName?: string) {
      return yield* collectFromConnected(
        yield* InstanceState.get(state),
        McpCatalog.resourceTemplates,
        "resource templates",
        (template) => template.uriTemplate,
        clientName,
      )
    })

    const withClient = Effect.fnUntraced(function* <A>(
      clientName: string,
      fn: (client: MCPClient, timeout?: number) => Promise<A>,
      label: string,
      target: string,
    ) {
      const s = yield* InstanceState.get(state)
      const client = s.clients[clientName]
      if (!client) {
        yield* Log.event("mcp.request.client.missing", { server: clientName, "mcp.operation": label })
        return undefined
      }
      const cfg = yield* cfgSvc.get()
      return yield* Effect.tryPromise({
        try: () => fn(client, requestTimeout(s, clientName, cfg.mcp?.servers?.[clientName], cfg.mcp?.timeout?.request)),
        catch: (error) => error,
      }).pipe(
        Effect.tapError((error) =>
          Log.event("mcp.request.failed", {
            server: clientName,
            "mcp.operation": label,
            "mcp.target": target,
            "mcp.error": Log.fault(error),
          }),
        ),
        Effect.orElseSucceed(() => undefined),
      )
    })

    const getPrompt = Effect.fn("MCP.getPrompt")(function* (
      clientName: string,
      name: string,
      args?: Record<string, string>,
    ) {
      return yield* withClient(
        clientName,
        (client, timeout) => client.getPrompt({ name, arguments: args }, { timeout }),
        "getPrompt",
        name,
      )
    })

    const readResource = Effect.fn("MCP.readResource")(function* (clientName: string, resourceUri: string) {
      return yield* withClient(
        clientName,
        (client, timeout) => client.readResource({ uri: resourceUri }, { timeout }),
        "readResource",
        resourceUri,
      )
    })

    const getMcpConfig = Effect.fnUntraced(function* (mcpName: string) {
      const s = yield* InstanceState.get(state)
      if (s.config[mcpName]) return s.config[mcpName]

      const cfg = yield* cfgSvc.get()
      const mcpConfig = cfg.mcp?.servers?.[mcpName]
      if (!mcpConfig || !isMcpConfigured(mcpConfig)) return undefined
      return mcpConfig
    })

    const requireMcpConfig = Effect.fnUntraced(function* (mcpName: string) {
      const mcpConfig = yield* getMcpConfig(mcpName)
      if (!mcpConfig) return yield* new NotFoundError({ name: mcpName })
      return mcpConfig
    })

    const startAuth = Effect.fn("MCP.startAuth")(function* (mcpName: string) {
      const mcpConfig = yield* requireMcpConfig(mcpName)
      if (mcpConfig.type !== "remote")
        return yield* new AuthUnavailableError({
          name: mcpName,
          reason: `MCP server ${mcpName} is not a remote server`,
        })
      if (mcpConfig.oauth === false)
        return yield* new AuthUnavailableError({
          name: mcpName,
          reason: `MCP server ${mcpName} has OAuth explicitly disabled`,
        })
      const url = remoteURL(mcpConfig.url)
      if (!url) return yield* new AuthUnavailableError({ name: mcpName, reason: `Invalid MCP URL for "${mcpName}"` })
      const sdk = yield* Effect.promise(() => McpSdk.load())

      const oauthConfig = typeof mcpConfig.oauth === "object" ? mcpConfig.oauth : undefined

      const effectiveRedirectUri =
        oauthConfig?.redirect_uri ??
        (oauthConfig?.callback_port ? `http://127.0.0.1:${oauthConfig.callback_port}${OAUTH_CALLBACK_PATH}` : undefined)

      yield* Effect.promise(() => McpOAuthCallback.ensureRunning(effectiveRedirectUri))

      const oauthState = Array.from(crypto.getRandomValues(new Uint8Array(32)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
      yield* auth.updateOAuthState(mcpName, oauthState)
      let capturedUrl: URL | undefined
      const authProvider = new McpOAuthPendingProvider(
        mcpName,
        mcpConfig.url,
        {
          clientId: oauthConfig?.client_id,
          clientSecret: oauthConfig?.client_secret,
          scope: oauthConfig?.scope,
          redirectUri: effectiveRedirectUri,
        },
        {
          onRedirect: async (url) => {
            capturedUrl = url
          },
        },
        auth,
      )

      const transport = new sdk.streamableHttp.StreamableHTTPClientTransport(url, {
        authProvider,
        requestInit: mcpConfig.headers ? { headers: mcpConfig.headers } : undefined,
      })
      const directory = yield* InstanceState.directory
      const globalTimeout = (yield* cfgSvc.get()).mcp?.timeout
      const connectTimeout = mcpConfig.timeout?.startup ?? globalTimeout?.startup ?? DEFAULT_TIMEOUT

      return yield* Effect.tryPromise({
        try: () => {
          const client = createClient(directory, sdk)
          return withTimeout(client.connect(transport), connectTimeout).then(async () => {
            await authProvider.commit()
            return { authorizationUrl: "", oauthState, client } satisfies AuthResult
          })
        },
        catch: (error) => error,
      }).pipe(
        Effect.catch((error) => {
          if (error instanceof UnauthorizedError && capturedUrl) {
            pendingOAuthTransports.set(mcpName, { transport, provider: authProvider })
            return Effect.succeed({ authorizationUrl: capturedUrl.toString(), oauthState } satisfies AuthResult)
          }
          return shutdownTransport(transport).pipe(Effect.andThen(Effect.die(error)))
        }),
      )
    })

    const authenticate = Effect.fn("MCP.authenticate")(function* (
      mcpName: string,
      onAuthorization?: (authorizationUrl: string) => void,
    ) {
      const attempt = yield* startAuth(mcpName).pipe(
        Effect.catchTag("MCP.AuthUnavailableError", (error) => Effect.succeed(error)),
      )
      if (attempt instanceof AuthUnavailableError) return { status: "failed", error: attempt.reason } satisfies Status
      const result: AuthResult = attempt
      if (!result.authorizationUrl) {
        const client = result.client
        const mcpConfig = yield* requireMcpConfig(mcpName).pipe(
          Effect.tapError(() => (client ? shutdownClient(client) : Effect.void)),
        )

        const globalTimeout = (yield* cfgSvc.get()).mcp?.timeout
        const requestTimeout = mcpConfig.timeout?.request ?? globalTimeout?.request
        const listed = client
          ? client.getServerCapabilities()?.tools
            ? yield* McpCatalog.defs(client, requestTimeout)
            : []
          : undefined
        if (!client || !listed) {
          if (client) yield* shutdownClient(client)
          return { status: "failed", error: "Failed to get tools" } satisfies Status
        }

        const s = yield* InstanceState.get(state)
        yield* auth.clearOAuthState(mcpName)
        return yield* storeClient(s, mcpName, client, listed, client.getInstructions()?.trim(), requestTimeout)
      }

      const callbackPromise = McpOAuthCallback.waitForCallback(result.oauthState, mcpName)
      onAuthorization?.(result.authorizationUrl)

      yield* Effect.tryPromise(() => open(result.authorizationUrl)).pipe(
        Effect.flatMap((subprocess) =>
          Effect.callback<void, Error>((resume) => {
            const timer = setTimeout(() => resume(Effect.void), 500)
            subprocess.on("error", (err) => {
              clearTimeout(timer)
              resume(Effect.fail(err))
            })
            subprocess.on("exit", (code) => {
              if (code !== null && code !== 0) {
                clearTimeout(timer)
                resume(Effect.fail(new Error(`Browser open failed with exit code ${code}`)))
              }
            })
          }),
        ),
        Effect.catch(() => {
          return events.publish(BrowserOpenFailed, { mcpName, url: result.authorizationUrl }).pipe(Effect.ignore)
        }),
      )

      const code = yield* Effect.promise(() => callbackPromise)

      const storedState = yield* auth.getOAuthState(mcpName)
      if (storedState !== result.oauthState) {
        yield* auth.clearOAuthState(mcpName)
        return { status: "failed", error: "OAuth state mismatch - potential CSRF attack" } satisfies Status
      }
      yield* auth.clearOAuthState(mcpName)
      return yield* finishAuth(mcpName, code)
    })

    const finishAuth = Effect.fn("MCP.finishAuth")(function* (mcpName: string, authorizationCode: string) {
      yield* requireMcpConfig(mcpName)
      const pending = pendingOAuthTransports.get(mcpName)
      if (!pending)
        return {
          status: "failed",
          error: `No pending OAuth flow for MCP server: ${mcpName}`,
        } satisfies Status

      const error = yield* Effect.tryPromise({
        try: () => pending.transport.finishAuth(authorizationCode),
        catch: (error) => error,
      }).pipe(
        Effect.match({
          onFailure: (error) => (error instanceof Error ? error.message : String(error)),
          onSuccess: () => undefined,
        }),
      )

      if (error) return { status: "failed", error: `OAuth completion failed: ${error}` } satisfies Status

      yield* Effect.promise(() => pending.provider?.commit() ?? Promise.resolve())
      yield* auth.clearCodeVerifier(mcpName)
      pendingOAuthTransports.delete(mcpName)

      const mcpConfig = yield* requireMcpConfig(mcpName)

      return yield* createAndStore(mcpName, { ...mcpConfig, disabled: false })
    })

    const removeAuth = Effect.fn("MCP.removeAuth")(function* (mcpName: string) {
      yield* auth.remove(mcpName)
      McpOAuthCallback.cancelPending(mcpName)
      pendingOAuthTransports.delete(mcpName)
    })

    const supportsOAuth = Effect.fn("MCP.supportsOAuth")(function* (mcpName: string) {
      const mcpConfig = yield* requireMcpConfig(mcpName)
      return mcpConfig.type === "remote" && mcpConfig.oauth !== false
    })

    const hasStoredTokens = Effect.fn("MCP.hasStoredTokens")(function* (mcpName: string) {
      const entry = yield* auth.get(mcpName)
      return !!entry?.tokens
    })

    const getAuthStatus = Effect.fn("MCP.getAuthStatus")(function* (mcpName: string) {
      const runtimeConfig = (yield* InstanceState.has(state))
        ? (yield* InstanceState.get(state)).config[mcpName]
        : undefined
      const mcpConfig = runtimeConfig ?? (yield* cfgSvc.get()).mcp?.servers?.[mcpName]
      if (!mcpConfig || !isMcpConfigured(mcpConfig) || mcpConfig.type !== "remote") return "not_authenticated"
      const entry = yield* auth.getForUrl(mcpName, mcpConfig.url)
      if (!entry?.tokens) return "not_authenticated"
      if (entry.tokens.expiresAt && entry.tokens.expiresAt < Date.now() / 1000) return "expired"
      return "authenticated"
    })

    return Service.of({
      status,
      clients,
      instructions,
      tools,
      prompts,
      resources,
      resourceTemplates,
      persist: persistServer,
      add,
      connect,
      disconnect,
      getPrompt,
      readResource,
      startAuth,
      authenticate,
      finishAuth,
      removeAuth,
      supportsOAuth,
      hasStoredTokens,
      getAuthStatus,
    })
  }),
)

export type AuthStatus = "authenticated" | "expired" | "not_authenticated"


export const defaultLayer = layer.pipe(
  Layer.provide(McpAuth.defaultLayer),
  Layer.provide(EventV2Bridge.defaultLayer),
  Layer.provide(Config.defaultLayer),
  Layer.provide(FSUtil.defaultLayer),
  Layer.provide(AgentConfigStore.defaultLayer),
  Layer.provide(CatalogStore.defaultLayer),
  Layer.provide(CommandConfigStore.defaultLayer),
  Layer.provide(ReferenceConfigStore.defaultLayer),
  Layer.provide(SettingsConfigStore.defaultLayer),
  Layer.provide(Database.defaultLayer),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [
    McpAuth.node,
    EventV2Bridge.node,
    Config.node,
    AgentConfigStore.node,
    CatalogStore.node,
    CommandConfigStore.node,
    ReferenceConfigStore.node,
    SettingsConfigStore.node,
    Database.node,
  ],
})

export * as MCP from "."
