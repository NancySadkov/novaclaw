import { Agent } from "@/agent/agent"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { ServerLocationServiceMap } from "@/location-service-map"
import { Location } from "@novaclaw/core/location"
import { AbsolutePath } from "@novaclaw/core/schema"
import { CommandList } from "@novaclaw/core/command/list"
import { GlobalBus } from "@/bus/global"
import { Command } from "@/command"
import * as InstanceState from "@/effect/instance-state"
import { AppRegistry } from "@novaclaw/core/app-registry"
import { StallTaxonomy } from "@novaclaw/core/observability/stall-taxonomy"
import { Global } from "@novaclaw/core/global"
import { DatabasePath } from "@novaclaw/core/database/db-path"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { Credential } from "@novaclaw/core/credential"
import { CredentialRepair } from "@novaclaw/core/credential/repair"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { Scratch } from "@novaclaw/core/scratch"
import { OsPlaces } from "@/server/os-places"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SessionExecutionTable, SessionTable } from "@novaclaw/core/session/sql"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { SchedulerModelView } from "@novaclaw/core/model/scheduler-model-view"
import { Catalog } from "@novaclaw/core/catalog"
import { ProviderRecovery } from "@novaclaw/core/session/runner/provider-recovery"
import { and, eq, isNull } from "drizzle-orm"
import { Database } from "@novaclaw/core/database/database"
import { DatabaseHealth } from "@novaclaw/core/database/health"
import { CatalogSeed } from "@novaclaw/core/catalog-seed"
import { NovaHealth } from "@novaclaw/core/nova-health"
import { CapabilityRegistry, type Snapshot as CapabilitySnapshot } from "@novaclaw/core/effect/capability-registry"
import { ProviderReach } from "@novaclaw/core/provider-reach"
import { ConfigProviderPreset } from "@novaclaw/core/config/provider-preset"
import { Offline } from "@novaclaw/core/offline"
import { Config } from "@/config/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { HostPressure } from "@/storage/host-pressure"
import { Effect, Layer } from "effect"
import fs from "fs/promises"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { ApiAppRegisterError } from "../groups/instance"
import { markInstanceForDisposal } from "../lifecycle"

let cachedRoots: Promise<string[]> | undefined
function probeRoots(): Promise<string[]> {
  cachedRoots ??= (async () => {
    if (process.platform !== "win32") return ["/"]
    const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i))
    const found = await Promise.all(
      letters.map((letter) =>
        fs.stat(`${letter}:\\`).then(
          () => `${letter}:\\`,
          () => undefined,
        ),
      ),
    )
    return found.filter((root): root is string => root !== undefined)
  })()
  return cachedRoots
}

export const instanceHandlers = HttpApiBuilder.group(InstanceHttpApi, "instance", (handlers) =>
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service
    const config = yield* Config.Service

    const dispose = Effect.fn("InstanceHttpApi.dispose")(function* () {
      yield* markInstanceForDisposal(yield* InstanceState.context)
      return true
    })

    const getPath = Effect.fn("InstanceHttpApi.path")(function* () {
      const ctx = yield* InstanceState.context
      const roots: string[] = yield* Effect.promise(() => probeRoots())
      const scratchDir = yield* Effect.promise(() => Scratch.ensure())
      const places = yield* Effect.promise(() => OsPlaces.probePlaces(Global.Path.home)).pipe(
        Effect.orElseSucceed(() => []),
      )
      return {
        home: Global.Path.home,
        state: Global.Path.state,
        config: Global.Path.config,
        data: Global.Path.data,
        worktree: ctx.worktree,
        directory: ctx.directory,
        roots,
        scratchDir,
        cache: Global.Path.cache,
        tmp: Global.Path.tmp,
        log: Global.Path.log,
        db: DatabasePath.path(),
        ...(Global.Path.explicitHome ? { instanceHome: Global.Path.explicitHome } : {}),
        ...(places.length > 0 ? { places } : {}),
      }
    })

    const getCommand = Effect.fn("InstanceHttpApi.command")(function* () {
      const directory = (yield* InstanceState.context).directory
      const entries = yield* CommandList.list.pipe(
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))),
      )
      return entries.map(
        (entry): Command.Info => ({
          name: entry.name,
          description: entry.description,
          agent: entry.agent,
          model: entry.model ? `${entry.model.providerID}/${entry.model.id}` : undefined,
          source: entry.source,
          template: entry.template,
          subtask: entry.subtask,
          hints: entry.hints ?? [],
        }),
      )
    })

    const getAgent = Effect.fn("InstanceHttpApi.agent")(function* () {
      const directory = (yield* InstanceState.context).directory
      return yield* Agent.listV2.pipe(
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))),
      )
    })

    const listApp = Effect.fn("InstanceHttpApi.appList")(function* () {
      return yield* Effect.tryPromise(() => AppRegistry.listApps()).pipe(Effect.orDie)
    })

    const registerApp = Effect.fn("InstanceHttpApi.appRegister")(function* (ctx: { payload: AppRegistry.SaveInput }) {
      const manifest = yield* Effect.tryPromise(() => AppRegistry.saveApp(ctx.payload)).pipe(
        Effect.mapError(
          (error) =>
            new ApiAppRegisterError({
              name: "AppRegisterError",
              data: { message: error.cause instanceof Error ? error.cause.message : String(error.cause) },
            }),
        ),
      )
      GlobalBus.emit("event", {
        directory: "global",
        payload: { type: "app.registered", properties: { id: manifest.id, title: manifest.title } },
      })
      return manifest
    })

    return handlers
      .handle("dispose", dispose)
      .handle(
        "diagnosis",
        Effect.fn("InstanceHttpApi.diagnosis")(function* (request: {
          readonly query: { readonly probe?: "provider" | undefined }
        }) {
          const storage = yield* HostPressure.Service
          const pressure = yield* storage.pressure().pipe(Effect.orElseSucceed(() => ({ level: "unknown" as const })))

          const { db } = yield* Database.Service
          const database = yield* DatabaseHealth.check(DatabaseHealth.executorOf(db)).pipe(
            Effect.orElseSucceed(() => ({ status: "unknown" as const, detail: "The store could not be read." })),
          )

          const capabilities = yield* CapabilityRegistry.Service.pipe(
            Effect.flatMap((registry) => registry.inspect()),
            Effect.orElseSucceed(() => [] as ReadonlyArray<CapabilitySnapshot>),
          )
          const schedulerState = capabilities.find((row) => row.name === "schedule-scheduler")?.status.state
          const downCapabilities = capabilities
            .filter((row) => row.status.state === "unavailable" && !NovaHealth.NAMED_CAPABILITY_ROWS.has(row.name))
            .map((row) => NovaHealth.fromCapability(row.name))

          const merged = (yield* ConfigStoreWrite.overlay((yield* config.getGlobal()) as Record<string, unknown>)) as {
            model?: string
            models?: Record<string, { url?: string }>
            provider_presets?: Record<string, { baseURL?: string }>
          }
          const target = ProviderReach.targetOf({
            model: merged.model,
            models: merged.models,
            presets: ConfigProviderPreset.effective(merged.provider_presets as never),
          })

          const providerRow =
            target === undefined
              ?
                undefined
              : target.baseURL === undefined
                ? NovaHealth.fromProvider({
                    name: target.name,
                    verdict: "unknown",
                    detail: "No address is configured for this provider.",
                  })
                :
                  ProviderReach.blockedByPolicy((yield* Offline.Service).policy, target.baseURL)
                  ? NovaHealth.fromProvider({ name: target.name, verdict: "blocked" })
                  : request.query.probe !== "provider"
                    ? NovaHealth.fromProvider({
                        name: target.name,
                        verdict: "unknown",
                        detail: "Not checked — checking contacts the provider.",
                      })
                    : NovaHealth.fromProvider({
                        name: target.name,
                        ...(yield* ProviderReach.probe({
                          url: `${target.baseURL.replace(/\/$/, "")}/models`,
                          fetcher: async (url, signal) => {
                            const response = await fetch(url, { signal })
                            return { ok: response.ok, status: response.status }
                          },
                        })),
                      })


          const credentials = yield* Effect.gen(function* () {
            const { db } = yield* Database.Service

            const settings = yield* SettingsConfigStore.Service
            const found = CredentialRepair.dedupe([
              ...(yield* CredentialRepair.scan([
                Credential.repairSource(db),
                InstanceIdentityStore.repairSource(db),
              ])),
              ...(yield* settings
                .unreadable()
                .pipe(Effect.catchCause(() => Effect.succeed([{ path: "runtime-settings" }])))),
            ])
            return { unreadable: found.length, notice: CredentialRepair.notice(found) }
          }).pipe(
            Effect.catchCause(() =>
              Effect.succeed({ unreadable: 1, notice: "Stored credentials could not be checked." }),
            ),
          )

          const unreadableConfig = yield* CatalogSeed.unreadableDocuments((yield* Global.Service).config).pipe(
            Effect.orElseSucceed(() => [] as readonly { readonly path: string; readonly notice: string }[]),
          )

          const signals = [
            NovaHealth.fromCredentials(
              credentials.notice === undefined
                ? { unreadable: credentials.unreadable }
                : { unreadable: credentials.unreadable, notice: credentials.notice },
            ),
            NovaHealth.fromPressure(pressure),
            NovaHealth.fromDatabase(database),
            NovaHealth.fromScheduler(schedulerState),
            NovaHealth.fromConfigDocument({ unreadable: unreadableConfig }),
            ...(providerRow === undefined ? [] : [providerRow]),
            ...downCapabilities,
          ]

          return { overall: NovaHealth.worst(signals), headline: NovaHealth.headline(signals), signals }
        }),
      )
      .handle(
        "scheduler",
        Effect.fn("InstanceHttpApi.scheduler")(function* () {
          const scheduler = yield* SessionScheduler.Service
          const devices = yield* scheduler.snapshot().pipe(Effect.orElseSucceed(() => []))
          const directory = (yield* InstanceState.context).directory
          const scope = locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))
          const catalog = yield* Catalog.Service.use((c) => c.model.available()).pipe(
            Effect.provide(scope),
            Effect.orElseSucceed(() => []),
          )
          const recovery = ProviderRecovery.decode(
            (yield* (yield* SettingsConfigStore.Service).all())["provider_recovery"],
          )
          const configured = yield* (yield* AgentConfigStore.Service).configured()
          const live = yield* (yield* Database.Service).db
            .select({ agent: SessionTable.agent, result: SessionTable.result, archived: SessionTable.time_archived, executionState: SessionExecutionTable.state })
            .from(SessionTable)
            .leftJoin(SessionExecutionTable, eq(SessionExecutionTable.session_id, SessionTable.id))
            .all()
            .pipe(Effect.orDie)
          const running = SchedulerModelView.runningOfficers(
            live.map((row) => ({
              agent: row.agent,
              result: row.result,
              archived: row.archived,
              executionState: row.executionState ?? undefined,
            })),
          )
          const assigned = SchedulerModelView.assignedModels(configured, running)
          const devicesByKey = new Map(devices.map((device) => [device.deviceKey, device]))
          const models = catalog.map((model) => {
            const key = `${model.providerID}/${model.id}`
            const entry = recovery[key]
            const officers = assigned.get(key) ?? []
            const device = devicesByKey.get(key)
            const holding =
              device !== undefined &&
              (device.inFlightInteractive.length > 0 || device.inFlightBatch.length > 0)
            const waiting =
              device !== undefined &&
              (device.waiting.length > 0 || device.queue.length > 0)
            const state: "idle" | "connecting" | "generating" | "retrying" =
              entry !== undefined ? "retrying" : holding ? "generating" : waiting ? "connecting" : "idle"
            return {
              key,
              label: model.name.trim() || String(model.id),
              assigned: officers.length > 0,
              officers,
              state,
              ...(entry === undefined
                ? {}
                : {
                    recovery: {
                      failures: entry.failures,
                      next: entry.next,
                      ...(entry.reason === undefined ? {} : { reason: entry.reason }),
                    },
                  }),
            }
          })
          return { devices, models }
        }),
      )
      .handle(
        "stalls",
        Effect.fn("InstanceHttpApi.stalls")(function* () {
          return StallTaxonomy.snapshot()
        }),
      )
      .handle("path", getPath)
      .handle("command", getCommand)
      .handle("agent", getAgent)
      .handle("appList", listApp)
      .handle("appRegister", registerApp)
  }),
).pipe(Layer.provide(ServerLocationServiceMap.layer))
