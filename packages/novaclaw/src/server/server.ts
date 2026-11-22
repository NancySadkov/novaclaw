import { armBodyIdle } from "./body-idle"

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer"
import { ConfigProvider, Context, Effect, Exit, Layer, Scope } from "effect"
import { HttpIncomingMessage, HttpRouter, HttpServer } from "effect/unstable/http"
import * as FileSystem from "effect/FileSystem"
import { OpenApi } from "effect/unstable/httpapi"
import { createServer } from "node:http"
import { InstallationVersion } from "@novaclaw/core/installation/version"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { BootProfile } from "@novaclaw/core/observability/boot-profile"
import { MDNS } from "./mdns"
import { HttpApiApp } from "./routes/instance/httpapi/server"
import { disposeMiddleware } from "./routes/instance/httpapi/lifecycle"
import { WebSocketTracker } from "@novaclaw/server/websocket-tracker"
import { PublicApi } from "./routes/instance/httpapi/public"
import type { CorsOptions } from "@novaclaw/server/cors"
import { lazy } from "@/util/lazy"
import { AfterListening } from "./after-listening"
import { Log } from "@novaclaw/schema/log"

// @ts-ignore This global is needed to prevent ai-sdk from logging warnings to stdout.
globalThis.AI_SDK_LOG_WARNINGS = false

BootProfile.mark("server:module-loaded")

export type Listener = {
  hostname: string
  port: number
  url: URL
  stop: (close?: boolean) => Promise<void>
}

type ServerApp = {
  fetch(request: Request): Response | Promise<Response>
  request(input: string | URL | Request, init?: RequestInit): Response | Promise<Response>
}

type ListenOptions = CorsOptions & {
  port: number
  hostname: string
  mdns?: boolean
  mdnsDomain?: string
  portIntent?: "required" | "preferred"
  memoMap?: Layer.MemoMap
  beforeBind?: () => Promise<void>
}
type ListenerState = {
  scope: Scope.Scope
  server: Context.Service.Shape<typeof HttpServer.HttpServer>
  http: ListenerServer
  websockets: WebSocketTracker.Interface
}
type EffectListener = Omit<Listener, "stop"> & {
  stop: (close?: boolean) => Effect.Effect<void>
}

interface ListenerServer {
  readonly closeAll: Effect.Effect<void>
}

class ListenerServerService extends Context.Service<ListenerServerService, ListenerServer>()(
  "@novaclaw/ListenerServer",
) {}

export const Default = lazy(() => {
  const handler = HttpApiApp.webHandler().handler
  const app: ServerApp = {
    fetch: (request: Request) => handler(request, HttpApiApp.context),
    request(input, init) {
      return app.fetch(input instanceof Request ? input : new Request(new URL(input, "http://localhost"), init))
    },
  }
  return { app }
})

export async function openapi() {
  return OpenApi.fromApi(PublicApi)
}

export let url: URL | undefined

export async function listen(opts: ListenOptions): Promise<Listener> {
  const listener = await Effect.runPromise(listenEffect(opts))
  return {
    hostname: listener.hostname,
    port: listener.port,
    url: listener.url,
    stop: (close?: boolean) => Effect.runPromiseExit(listener.stop(close)).then(() => undefined),
  }
}

const listenEffect: (opts: ListenOptions) => Effect.Effect<EffectListener, unknown> = Effect.fn("Server.listen")(
  function* (opts: ListenOptions) {
    BootProfile.mark("server:listen-start")
    const state = yield* startWithPortFallback(opts)
    const address = yield* tcpAddress(state)
    BootProfile.mark("server:tcp-address")
    const listenerUrl = makeURL(opts.hostname, address.port)
    const unpublishMdns = yield* setupMdns(opts, address.port, state.scope)
    BootProfile.mark("server:mdns")
    url = listenerUrl
    BootProfile.mark("server:listening")
    AfterListening.open()
    const segment = BootProfile.entryPoint()
    BootProfile.report(segment === "serve" ? "novaclaw serve" : "electron sidecar", BootProfile.PHASES[segment])

    return {
      hostname: opts.hostname,
      port: address.port,
      url: listenerUrl,
      stop: yield* makeStop(state, unpublishMdns, listenerUrl),
    }
  },
)

function listenerLayer(opts: ListenOptions, port: number) {
  return Layer.unwrap(
    Effect.map(HttpRouter.HttpRouter, (router) =>
      HttpServer.serve(router.asHttpEffect(), disposeMiddleware).pipe(
        Layer.provideMerge(
          Layer.tap(serverLayer({ port, hostname: opts.hostname }), () =>
            Effect.sync(() => BootProfile.mark("server:http-bound")),
          ),
        ),
      ),
    ),
  ).pipe(
    Layer.provideMerge(
      Layer.tap(HttpApiApp.createRoutes(opts), () =>
        Effect.sync(() => BootProfile.mark("server:services-built")).pipe(
          Effect.andThen(opts.beforeBind === undefined ? Effect.void : Effect.promise(opts.beforeBind)),
        ),
      ),
    ),
    Layer.provide(HttpRouter.layer),
    Layer.provideMerge(WebSocketTracker.layer),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv())),
  )
}

class PortUnavailableError extends Error {
  constructor(
    readonly port: number,
    cause: unknown,
  ) {
    super(`Port ${port} is already in use, so NovaClaw could not start there.`, { cause })
    this.name = "PortUnavailableError"
  }
}

function startWithPortFallback(opts: ListenOptions) {
  if (opts.port === 0) return startListener(opts, 4096).pipe(Effect.catch(() => startListener(opts, 0)))

  if (opts.portIntent === "preferred")
    return startListener(opts, opts.port).pipe(Effect.catch(() => startListener(opts, 0)))

  return startListener(opts, opts.port).pipe(
    Effect.catch((cause) => Effect.fail(new PortUnavailableError(opts.port, cause))),
  )
}

function startListener(opts: ListenOptions, port: number) {
  const scope = Scope.makeUnsafe()
  return Layer.buildWithMemoMap(listenerLayer(opts, port), opts.memoMap ?? Layer.makeMemoMapUnsafe(), scope).pipe(
    Effect.provide(HttpApiApp.context),
    Effect.onError(() => Scope.close(scope, Exit.void).pipe(Effect.ignore)),
    Effect.map(
      (ctx): ListenerState => ({
        scope,
        server: Context.get(ctx, HttpServer.HttpServer),
        http: Context.get(ctx, ListenerServerService),
        websockets: Context.get(ctx, WebSocketTracker.Service),
      }),
    ),
  )
}

function tcpAddress(state: ListenerState) {
  return Effect.gen(function* () {
    if (state.server.address._tag === "TcpAddress") return state.server.address
    yield* Scope.close(state.scope, Exit.void).pipe(Effect.ignore)
    return yield* Effect.die(new Error(`Unexpected HttpServer address tag: ${state.server.address._tag}`))
  })
}

function makeURL(hostname: string, port: number) {
  const result = new URL("http://localhost")
  result.hostname = hostname
  result.port = String(port)
  return result
}

function setupMdns(opts: ListenOptions, port: number, scope: Scope.Scope) {
  return Effect.gen(function* () {
    const publish =
      opts.mdns && port && opts.hostname !== "127.0.0.1" && opts.hostname !== "localhost" && opts.hostname !== "::1"
    if (publish) {
      const unpublish = yield* Effect.cached(Effect.sync(() => MDNS.unpublish()))
      const txt = yield* InstanceIdentityStore.Service.pipe(
        Effect.flatMap((identity) => identity.get()),
        Effect.provide(InstanceIdentityStore.defaultLayer),
        Effect.map((id) => ({ id, v: InstallationVersion })),
        Effect.catch(() => Effect.succeed(undefined)),
      )
      yield* Scope.addFinalizer(scope, unpublish)
      yield* Effect.promise(() => MDNS.publish(port, opts.mdnsDomain, txt))
      return unpublish
    }
    if (opts.mdns) {
      yield* Log.event("server.mdns.publish.skipped", {})
    }
    return Effect.void
  })
}

function makeStop(state: ListenerState, unpublishMdns: Effect.Effect<void>, listenerUrl: URL) {
  return Effect.gen(function* () {
    const forceCloseOnce = yield* Effect.cached(forceClose(state).pipe(Effect.ignore))
    const closeScopeOnce = yield* Effect.cached(
      Scope.close(state.scope, Exit.void).pipe(
        Effect.ignore,
        Effect.ensuring(
          Effect.sync(() => {
            if (url === listenerUrl) url = undefined
          }),
        ),
      ),
    )

    return (close?: boolean) =>
      Effect.gen(function* () {
        yield* unpublishMdns
        if (close) yield* forceCloseOnce
        yield* closeScopeOnce
      })
  })
}

function forceClose(state: ListenerState) {
  return Effect.all([state.http.closeAll, state.websockets.closeAll], { concurrency: "unbounded", discard: true })
}

function serverLayer(opts: { port: number; hostname: string }) {
  const server = createServer()
  server.requestTimeout = 0
  server.keepAliveTimeout = 65_000
  const bodyIdleMs = Number(process.env.NOVACLAW_BODY_IDLE_MS ?? 30_000)
  server.on("request", (req, res) => void armBodyIdle(req, res, bodyIdleMs))
  const serverRef = { closeStarted: false, forceStop: false }
  const close = server.close.bind(server)
  server.close = ((callback?: Parameters<typeof server.close>[0]) => {
    serverRef.closeStarted = true
    const result = close(callback)
    if (serverRef.forceStop) server.closeAllConnections()
    return result
  }) as typeof server.close

  return Layer.mergeAll(
    Layer.succeed(HttpIncomingMessage.MaxBodySize, FileSystem.MiB(64)),
    NodeHttpServer.layer(() => server, { port: opts.port, host: opts.hostname, gracefulShutdownTimeout: "1 second" }),
    Layer.succeed(ListenerServerService)(
      ListenerServerService.of({
        closeAll: Effect.sync(() => {
          serverRef.forceStop = true
          if (serverRef.closeStarted) server.closeAllConnections()
        }),
      }),
    ),
  )
}

export * as Server from "./server"
