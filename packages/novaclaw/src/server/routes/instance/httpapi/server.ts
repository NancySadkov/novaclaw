import { Config as EffectConfig, Context, Effect, Exit, Layer, Scope } from "effect"
import { HttpApiBuilder, OpenApi } from "effect/unstable/httpapi"
import {
  HttpEffect,
  HttpMiddleware,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/unstable/http"
import * as Socket from "effect/unstable/socket/Socket"
import { FSUtil } from "@novaclaw/core/fs-util"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { WorkProjects } from "@novaclaw/core/work-project/store"
import { NudgeService } from "@novaclaw/core/nudge-service"
import { ConfigSeedStartup } from "@novaclaw/core/config-seed-startup"
import { CatalogGhosts } from "@novaclaw/core/catalog/ghosts"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { CommunityChannels } from "@novaclaw/core/community/channels"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityPost } from "@novaclaw/core/community/post"
import { CommunityPeers } from "@novaclaw/core/community/peers"
import { CommunityDirect } from "@novaclaw/core/community/dm"
import { CommunityAnswer } from "@novaclaw/core/community/answer"
import { CommunityAnnouncement } from "@novaclaw/core/community/announcement"
import { CommunityObservation } from "@novaclaw/core/community/observation"
import { CommunityOffer } from "@novaclaw/core/community/offer"
import { CommunitySearch } from "@novaclaw/core/community/search"
import { CommunitySuccession } from "@novaclaw/core/community/succession"
import { CommunityDht } from "@novaclaw/core/community/dht"
import { CommunitySync } from "@novaclaw/core/community/sync"
import { CommunityTransport } from "@novaclaw/core/community/transport"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { NovaGarb } from "@novaclaw/core/novagarb/service"
import { Train } from "@novaclaw/core/train"
import { Global } from "@novaclaw/core/global"
import * as Observability from "@novaclaw/core/observability"
import { Agent } from "@/agent/agent"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { Workspace } from "@/control-plane/workspace"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Format } from "@/format"
import { Git } from "@/git"
import { MCP } from "@/mcp"
import { McpAuth } from "@/mcp/auth"
import { InstanceStore } from "@/project/instance-store"
import { Vcs } from "@/project/vcs"
import { HostPressure } from "@/storage/host-pressure"
import { Truncate } from "@/tool/truncate"
import { Worktree } from "@/worktree"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { WorkerWatch } from "@/storage/worker-watch"
import { MoveSession } from "@novaclaw/core/control-plane/move-session"
import { Credential } from "@novaclaw/core/credential"
import { Database } from "@novaclaw/core/database/database"
import { DatabaseHistory } from "../../../../storage/database-history"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionReceipt } from "@novaclaw/core/session/receipt"
import { ScheduleScheduler } from "@novaclaw/core/schedule/scheduler"
import { RecipeBuiltin } from "@novaclaw/core/recipe-builtin"
import { LocalModelRuntime } from "@/local-model/runtime"
import { SessionDriveState } from "@novaclaw/core/session/runner/drive-state"
import { MessengerDrivers } from "@novaclaw/core/messenger/drivers"
import { NovaclawExternalDriverSource } from "../../../../messenger/external-driver-source"
import { MessengerGateway } from "@novaclaw/core/messenger/gateway"
import { MessengerLogin } from "@novaclaw/core/messenger/login"
import { MessengerPace } from "@novaclaw/core/messenger/pace"
import { MessengerStore } from "@novaclaw/core/messenger/store"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { SessionStore } from "@novaclaw/core/session/store"
import { LocationServiceMap } from "@novaclaw/core/location-service-map"
import { llmClient } from "@novaclaw/core/effect/app-node-platform"
import { Offline } from "@novaclaw/core/offline"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { LayerNodePlatform } from "@novaclaw/core/effect/app-node-platform"
import { SessionTable } from "@novaclaw/core/session/sql"
import { RecoveryProber } from "../../../../server/recovery-prober"
import { and, isNull } from "drizzle-orm"
import { HttpClient } from "effect/unstable/http"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { CapabilityRegistry } from "@novaclaw/core/effect/capability-registry"
import { httpClient } from "@novaclaw/core/effect/app-node-platform"
import { EventV2 } from "@novaclaw/core/event"
import { ModelsDev } from "@novaclaw/core/models-dev"
import { Npm } from "@novaclaw/core/npm"
import { ProjectV2 } from "@novaclaw/core/project"
import { Ticket } from "@novaclaw/core/ticket"
import { Ripgrep } from "@novaclaw/core/ripgrep"
import { AgentRemoval } from "@novaclaw/core/agent/removal"
import { AgentReassignment } from "@novaclaw/core/agent/reassignment"
import { AgentLifecycle } from "@novaclaw/core/agent/lifecycle"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionComponentRegistry } from "@novaclaw/core/session/component-registry"
import { ProviderCapabilityStore } from "@novaclaw/core/provider-capability-store"
import { SessionEffectiveConfig } from "@novaclaw/core/session/effective-config"
import { SessionTags } from "@novaclaw/core/session/tags"
import { SessionPresence } from "@novaclaw/core/session/presence"
import { lazy } from "@/util/lazy"
import { CorsConfig, isAllowedCorsOrigin, type CorsOptions } from "@novaclaw/server/cors"
import { serveUIEffect } from "@/server/shared/ui"
import { AfterListening } from "@/server/after-listening"
import { ServerAuth } from "@/server/auth"
import { InstanceHttpApi, RootHttpApi } from "./api"
import { runtimeApi } from "@novaclaw/server/api"
import { PublicApi } from "./public"
import { authorizationLayer, authorizationRouterMiddleware, serverAuthorizationLayer } from "./middleware/authorization"
import { configHandlers } from "./handlers/config"
import { controlHandlers } from "./handlers/control"
import { controlPlaneHandlers } from "./handlers/control-plane"
import { adhocHandlers } from "./handlers/adhoc"
import { capabilityHandlers } from "./handlers/capability"
import { pluginHandlers } from "./handlers/plugin"
import { usageHandlers } from "./handlers/usage"
import { backgroundDiscovery, communityHandlers, communityPeerHandlers } from "./handlers/community"
import { clientStateHandlers } from "./handlers/client-state"
import { deviceLinkHandlers, deviceSocketHandlers } from "./handlers/device-link"
import { ClientState } from "@novaclaw/core/client-state/client-state"
import { DeviceLinkRegistry } from "@novaclaw/core/device-link/device-link-registry"
import { experimentalHandlers } from "./handlers/experimental"
import { fileHandlers } from "./handlers/file"
import { globalHandlers } from "./handlers/global"
import { instanceHandlers } from "./handlers/instance"
import { registryHandlers } from "./handlers/registry"
import { mcpHandlers } from "./handlers/mcp"
import { policyHandlers } from "./handlers/policy"
import { providerHandlers } from "./handlers/provider"
import { shellHandlers } from "./handlers/shell"
import { syncHandlers } from "./handlers/sync"
import { vcsHandlers } from "./handlers/vcs"
import { handlers } from "@novaclaw/server/handlers"
import { ServerLocationServiceMap } from "@/location-service-map"
import { SessionExecutionWorker } from "@/session-worker/execution"
import { layer as locationLayer } from "@novaclaw/server/location"
import { sessionLocationLayer } from "@novaclaw/server/middleware/session-location"
import { schemaErrorLayer as v2SchemaErrorLayer } from "@novaclaw/server/middleware/schema-error"
import { instanceContextLayer } from "./middleware/instance-context"
import { workspaceRoutingLayer } from "./middleware/workspace-routing"
import { disposeMiddleware, locationDisposerLayer } from "./lifecycle"
import { memoMap } from "@novaclaw/core/effect/memo-map"
import { compressionLayer } from "./middleware/compression"
import { corsVaryFix } from "./middleware/cors-vary"
import { corsOutcomeLog } from "./middleware/cors-outcome-log"
import { emptyJsonBodyLayer } from "./middleware/empty-json-body"
import { mutationOriginLayer } from "./middleware/mutation-origin"
import { peerDoorLayer } from "./middleware/peer-door"
import { errorLayer } from "./middleware/error"
import { fenceLayer } from "./middleware/fence"
import { schemaErrorLayer } from "./middleware/schema-error"
import { Log } from "@novaclaw/schema/log"

export const context = Context.makeUnsafe<unknown>(new Map())

const sharedLocationServiceMap = ServerLocationServiceMap.layer

const cors = (corsOptions?: CorsOptions) =>
  HttpRouter.middleware(
    HttpMiddleware.cors({
      allowedOrigins: (origin) => isAllowedCorsOrigin(origin, corsOptions),
      maxAge: 86_400,
    }),
    { global: true },
  )

const authOnlyRouterLayer = authorizationRouterMiddleware.layer.pipe(Layer.provide(ServerAuth.Config.defaultLayer))
const httpApiAuthLayer = authorizationLayer.pipe(Layer.provide(ServerAuth.Config.defaultLayer))
const globalHandlersWithAuth = globalHandlers.pipe(Layer.provide(ServerAuth.Config.defaultLayer))
const workspaceRoutingLive = workspaceRoutingLayer.pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal))
const rootApiRoutes = HttpApiBuilder.layer(RootHttpApi).pipe(
  Layer.provide([controlHandlers, controlPlaneHandlers, globalHandlersWithAuth]),
  Layer.provide(schemaErrorLayer),
  Layer.provide(httpApiAuthLayer),
)
const instanceApiRoutes = HttpApiBuilder.layer(InstanceHttpApi).pipe(
  Layer.provide([
    adhocHandlers,
    capabilityHandlers,
    pluginHandlers,
    usageHandlers,
    communityHandlers,
    communityPeerHandlers,
    clientStateHandlers,
    deviceLinkHandlers,
    deviceSocketHandlers,
    configHandlers,
    experimentalHandlers,
    fileHandlers,
    instanceHandlers,
    registryHandlers,
    mcpHandlers,
    policyHandlers,
    providerHandlers,
    shellHandlers,
    syncHandlers,
  ]),
)

const instanceRoutes = instanceApiRoutes.pipe(
  Layer.provide([httpApiAuthLayer, peerDoorLayer, workspaceRoutingLive, instanceContextLayer, schemaErrorLayer]),
)
const serverRoutes = HttpApiBuilder.layer(runtimeApi()).pipe(
  Layer.provide([handlers, vcsHandlers]),
  Layer.provide([serverAuthorizationLayer, v2SchemaErrorLayer, workspaceRoutingLive]),
)

const docResponse = lazy(() => HttpServerResponse.jsonUnsafe(OpenApi.fromApi(PublicApi)))

const docRoute = HttpRouter.use((router) => router.add("GET", "/doc", () => Effect.succeed(docResponse()))).pipe(
  Layer.provide(authOnlyRouterLayer),
)

export function createUIRoute(embeddedWebUI?: Record<string, string>) {
  return HttpRouter.use((router) =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const flags = yield* RuntimeFlags.Service
      const serve = (request: HttpServerRequest.HttpServerRequest) =>
        serveUIEffect(request, { fs, disableEmbeddedWebUi: flags.disableEmbeddedWebUi, embeddedWebUI })
      yield* router.add("GET", "/*", serve)
    }),
  ).pipe(Layer.provide(authOnlyRouterLayer))
}

const uiRoute = createUIRoute()

type RouteRequirements =
  | HttpRouter.HttpRouter
  | HttpRouter.Request<"Error", unknown>
  | HttpRouter.Request<"GlobalError", unknown>
  | HttpRouter.Request<"Requires", unknown>
  | HttpRouter.Request<"GlobalRequires", never>

const app = LayerNode.group([
  Npm.node,
  FSUtil.node,
  Global.node,
  AgentConfigStore.node,
  WorkProjects.node,
  NudgeService.node,
  CatalogStore.node,
  CommandConfigStore.node,
  SettingsConfigStore.node,
  NovaGarb.node,
  Train.node,
  Train.runnerNode,
  InstanceIdentityStore.node,
  SessionStore.node,
  LocationServiceMap.node,
  llmClient,
  CommunityContacts.node,
  CommunityChannels.node,
  CommunityPeers.node,
  CommunityDirect.node,
  CommunityAnswer.node,
  CommunityObservation.node,
  CommunityOffer.node,
  CommunitySearch.node,
  CommunitySuccession.node,
  CommunitySync.node,
  CommunityTransport.node,
  CommunityDht.node,
  CommunityPost.node,
  CommunityAnnouncement.node,
  ClientState.node,
  DeviceLinkRegistry.node,
  DeviceLinkRegistry.bridgeNode,
  ReferenceConfigStore.node,
  Database.node,
  Database.maintenanceNode,
  DatabaseHistory.node,
  SessionDriveState.node,
  CapabilityRegistry.node,
  SessionScheduler.node,
  SessionExecutionAttempt.node,
  SessionReceipt.node,
  Auth.node,
  Config.node,
  Git.node,
  Ripgrep.node,
  HostPressure.node,
  LocalModelRuntime.managerNode,
  ModelsDev.node,
  Agent.node,
  SessionProjector.node,
  AgentReassignment.node,
  AgentLifecycle.node,
  AgentRemoval.node,
  WorkerWatch.node,
  RuntimeFlags.node,
  EventV2Bridge.node,
  MCP.node,
  McpAuth.node,
  Truncate.node,
  Format.node,
  Vcs.node,
  Workspace.node,
  Worktree.node,
  InstanceStore.node,
  CommunityConsent.node,
  Offline.node,
  httpClient,
  EventV2.node,
  SessionComponentRegistry.node,
  ProviderCapabilityStore.node,
  SessionEffectiveConfig.node,
  SessionTags.node,
  SessionPresence.node,
  ProjectV2.node,
  Ticket.node,
])

const messengerBase = Layer.mergeAll(
  MessengerStore.layer,
  MessengerDrivers.layer.pipe(Layer.provide(NovaclawExternalDriverSource.layer)),
  Credential.layer,
)
const messengerGatewayCapability = LayerNode.compile(MessengerGateway.sharedCapabilityNode).pipe(
  Layer.provide([messengerBase, MessengerPace.layer]),
)
const messengerLoginCapability = LayerNode.compile(MessengerLogin.sharedCapabilityNode).pipe(
  Layer.provide(messengerBase),
)
const messengerCapabilityHandles = Layer.mergeAll(messengerGatewayCapability, messengerLoginCapability)
const messengerServices = Layer.mergeAll(messengerBase, messengerGatewayCapability, messengerLoginCapability)
const messengerCapabilityStartup = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* CapabilityRegistry.Service
    const gateway = yield* MessengerGateway.CapabilityService
    const login = yield* MessengerLogin.CapabilityService
    yield* registry.register("messenger", gateway)
    yield* registry.register("messenger-login", login)
    yield* Effect.forkScoped(AfterListening.after(gateway.get.pipe(Effect.asVoid)))
  }),
).pipe(Layer.provide(messengerCapabilityHandles))
const scheduleSchedulerCapability = LayerNode.compile(ScheduleScheduler.sharedCapabilityNode)
const scheduleSchedulerStartup = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* CapabilityRegistry.Service
    const scheduler = yield* ScheduleScheduler.CapabilityService
    yield* registry.register("schedule-scheduler", scheduler)
    yield* Effect.forkScoped(AfterListening.after(scheduler.get.pipe(Effect.asVoid)))
  }),
).pipe(Layer.provide(scheduleSchedulerCapability))

const recoveryProberStartup = Layer.effectDiscard(
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const settings = yield* SettingsConfigStore.Service
    const database = yield* Database.Service
    const locations = yield* LocationServiceMap.Service
    const directories = () =>
      database.db
        .selectDistinct({ directory: SessionTable.directory })
        .from(SessionTable)
        .where(and(isNull(SessionTable.result), isNull(SessionTable.time_archived)))
        .all()
        .pipe(
          Effect.map((rows) =>
            rows
              .map((row) => row.directory)
              .filter((directory): directory is string => typeof directory === "string" && directory !== ""),
          ),
          Effect.orElseSucceed(() => [] as string[]),
        )
    yield* Effect.forkScoped(
      AfterListening.after(
        RecoveryProber.start({ client, settings, locations, directories }).pipe(Effect.catchCause(() => Effect.void)),
      ),
    )
  }),
).pipe(Layer.provide(LayerNode.compile(LayerNodePlatform.httpClient)))

const recipeSeedStartup = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.gen(function* () {
      const seeded = yield* Effect.promise(() => RecipeBuiltin.seed())
      if (seeded.created.length > 0)
        yield* Log.event("server.recipes.seeded", { "server.created": seeded.created.length })
    }).pipe(Effect.catchCause(() => Effect.void)),
  ),
)

const communityDiscoveryStartup = Layer.effectDiscard(Effect.forkScoped(AfterListening.after(backgroundDiscovery)))

const catalogSeedStartup = Layer.effectDiscard(
  Effect.gen(function* () {
    const global = yield* Global.Service
    yield* ConfigSeedStartup.seedAll(global.config, global.home)
  }),
)

const ghostSweepStartup = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.gen(function* () {
      const { swept, report } = yield* CatalogGhosts.sweepAtBoot()
      if (!swept) return
      if (report.ghosts.length === 0 && report.repinned.length === 0 && !report.defaultCleared) return
      yield* Log.event("config.ghosts.pruned", {
        "catalog.ghosts": report.ghosts,
        "catalog.officers-repinned": report.repinned,
        "catalog.default-cleared": report.defaultCleared,
      })
      if (report.agents) yield* ConfigStoreWrite.refreshDomain("agents").pipe(Effect.ignore)
      if (report.devices) yield* ConfigStoreWrite.refreshDomain("devices").pipe(Effect.ignore)
      if (report.defaultCleared) yield* ConfigStoreWrite.refreshDomain("catalog").pipe(Effect.ignore)
    }).pipe(Effect.catchCause(() => Effect.void)),
  ),
)

export function createRoutes(
  corsOptions?: CorsOptions,
): Layer.Layer<never, EffectConfig.ConfigError, RouteRequirements> {
  return Layer.mergeAll(
    rootApiRoutes,
    instanceRoutes,
    serverRoutes,
    docRoute,
    uiRoute,
    locationDisposerLayer,
  ).pipe(
    Layer.provide([
      errorLayer,
      compressionLayer,
      corsOutcomeLog,
      corsVaryFix,
      fenceLayer,
      mutationOriginLayer,
      emptyJsonBodyLayer,
      cors(corsOptions),
      MoveSession.defaultLayer,
      HttpServer.layerServices,
    ]),
    Layer.provide(Layer.succeed(CorsConfig)(corsOptions)),
    Layer.provideMerge(Observability.layer),

    Layer.provide(sessionLocationLayer),
    Layer.provide(locationLayer),
    Layer.provide(messengerServices),
    Layer.provideMerge(messengerCapabilityStartup),
    Layer.provideMerge(scheduleSchedulerStartup),
    Layer.provideMerge(recoveryProberStartup),
    Layer.provide(
      SessionV2.defaultLayer.pipe(
        Layer.provide(SessionExecutionWorker.defaultLayer),
        Layer.provide(sharedLocationServiceMap),
      ),
    ),
    Layer.provide(SessionExecutionWorker.defaultLayer),
    Layer.provide(sharedLocationServiceMap),

    Layer.provideMerge(catalogSeedStartup),
    Layer.provideMerge(ghostSweepStartup),
    Layer.provideMerge(recipeSeedStartup),
    Layer.provideMerge(communityDiscoveryStartup),
    Layer.provide(AppNodeBuilder.build(app, [[SessionExecution.node, SessionExecutionWorker.node]])),
  )
}

export const routes = createRoutes()

export const buildWebHandler = Effect.gen(function* () {
  const scope = Scope.makeUnsafe()
  const handlerLayer = Layer.provideMerge(routes, HttpRouter.layer) as Layer.Layer<
    HttpRouter.HttpRouter,
    EffectConfig.ConfigError
  >
  const services = yield* Layer.buildWithMemoMap(handlerLayer, memoMap, scope).pipe(
    Effect.onError(() => Scope.close(scope, Exit.void).pipe(Effect.ignore)),
    Effect.orDie,
  )
  const router = Context.get(services, HttpRouter.HttpRouter)
  const handler = HttpEffect.toWebHandlerWith<HttpRouter.HttpRouter, HttpServerRequest.HttpServerRequest | Scope.Scope>(
    services,
  )(router.asHttpEffect(), disposeMiddleware)
  return {
    handler: (request: Request) => handler(request),
    dispose: Scope.close(scope, Exit.void),
  }
})

export const webHandler = lazy(() =>
  HttpRouter.toWebHandler(routes, {
    disableLogger: true,
    memoMap,
    middleware: disposeMiddleware,
  }),
)

export * as HttpApiApp from "./server"
