import { Config } from "@/config/config"
import { Config as ConfigV2 } from "@novaclaw/core/config"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { GlobalBus, type GlobalEvent as GlobalBusEvent } from "@/bus/global"
import { EventV2 } from "@novaclaw/core/event"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { InvalidRequestError } from "../errors"
import { MDNS } from "@/server/mdns"
import { disposeAllInstancesAndEmitGlobalDisposed } from "@/server/global-lifecycle"
import { InstallationVersion } from "@novaclaw/core/installation/version"
import { LocalModelManager } from "@novaclaw/core/local-model-manager"
import type { ConfigLocalModelCatalog } from "@novaclaw/core/config/local-model-catalog"
import { HostPressure } from "@/storage/host-pressure"
import { Pressure } from "@/storage/pressure"
import { ResourceUsage } from "@/storage/resource-usage"
import { WorkerRegistry } from "@/storage/worker-registry"
import { ProcessCommit } from "@novaclaw/core/util/process-commit"
import { Effect, Queue, Schema } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerResponse } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import * as Sse from "effect/unstable/encoding/Sse"
import { RootHttpApi } from "../api"
import { Log } from "@novaclaw/schema/log"
import { mutateConfig } from "./config-mutation"
import { ServerAuth } from "@/server/auth"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { createOverflowTerminatingHandler } from "./overflow-handler"

function eventData(data: unknown): Sse.Event {
  return {
    _tag: "Event",
    event: "message",
    id: undefined,
    data: JSON.stringify(data),
  }
}

const EVENT_STREAM_BUFFER = 1024

function eventResponse() {
  return Effect.gen(function* () {
    yield* Log.event("server.global.event.connected", {})
    const events = Stream.callback<GlobalBusEvent>(
      (queue) => {
        let buffered = 0
        let handler: (event: GlobalBusEvent) => void
        handler = createOverflowTerminatingHandler(
          queue,
          (event) => {
            if (!Queue.offerUnsafe(queue, event)) return false
            buffered++
            return true
          },
          () => {
            GlobalBus.off("event", handler)
            Effect.runFork(
              Log.event("server.global.event.overflow", { "server.stream": "global", "server.buffered": buffered }),
            )
          },
        )
        return Effect.acquireRelease(
          Effect.sync(() => GlobalBus.on("event", handler)),
          () => Effect.sync(() => GlobalBus.off("event", handler)),
        )
      },
      { bufferSize: EVENT_STREAM_BUFFER },
    )
    const heartbeat = Stream.tick("5 seconds").pipe(
      Stream.drop(1),
      Stream.map(() => ({ payload: { id: EventV2.ID.create(), type: "server.heartbeat", properties: {} } })),
    )

    return HttpServerResponse.stream(
      Stream.make({ payload: { id: EventV2.ID.create(), type: "server.connected", properties: {} } }).pipe(
        Stream.concat(events.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }))),
        Stream.map(eventData),
        Stream.pipeThroughChannel(Sse.encode()),
        Stream.encodeText,
        Stream.ensuring(Log.event("server.global.event.disconnected", {})),
      ),
      {
        contentType: "text/event-stream",
        headers: {
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
          "X-Content-Type-Options": "nosniff",
        },
      },
    )
  })
}

export const globalHandlers = HttpApiBuilder.group(RootHttpApi, "global", (handlers) =>
  Effect.gen(function* () {
    const config = yield* Config.Service
    const identity = yield* InstanceIdentityStore.Service
    const localModels = yield* LocalModelManager.Service
    const storage = yield* HostPressure.Service
    const launchAuth = yield* ServerAuth.Config
    const settings = yield* SettingsConfigStore.Service

    const health = Effect.fn("GlobalHttpApi.health")(function* () {
      const self = yield* identity.identity()
      const sealing = yield* identity.sealingKey()
      const auth = ServerAuth.resolve(launchAuth, yield* settings.serverPassword())
      return {
        healthy: true as const,
        version: InstallationVersion,
        auth: { required: ServerAuth.required(auth.config), source: auth.source },
        instanceID: self.id,
        networkID: self.networkID,
        sealingKey: sealing.publicKey,
        sealingSignature: sealing.signature,
      }
    })

    const identityBackup = Effect.fn("GlobalHttpApi.identityBackup")(function* () {
      return yield* identity.backup()
    })

    const identityRestore = Effect.fn("GlobalHttpApi.identityRestore")(function* (ctx: {
      readonly payload: {
        readonly backup: InstanceIdentityStore.Backup
        readonly replace?: boolean
      }
    }) {
      const restored = yield* identity
        .restore(ctx.payload.backup, { replace: ctx.payload.replace === true })
        .pipe(
          Effect.catchTag("InstanceIdentityStore.RestoreError", (error) =>
            Effect.fail(new InvalidRequestError({ message: error.message })),
          ),
        )
      return { id: restored.id, networkID: restored.networkID }
    })

    const discovery = Effect.fn("GlobalHttpApi.discovery")(function* () {
      const self = yield* identity.get()
      const found = yield* Effect.promise(() => MDNS.browse())
      return {
        instances: found.map((instance) => ({
          ...instance,
          self: instance.instanceID === self,
        })),
      }
    })

    const pressure = Effect.fn("GlobalHttpApi.pressure")(function* () {
      const report = yield* storage.pressure()
      return {
        measuredAt: Date.now(),
        memory: report.memory,
        level: report.level,
        memoryLevel: Pressure.memoryLevel(report.memory, report.thresholds),
      }
    })

    const memoryLayout = Effect.fn("GlobalHttpApi.memoryLayout")(function* () {
      const report = yield* storage.pressure()
      const usage = process.memoryUsage()
      const targets = [
        { pid: process.pid, role: "server", label: "instance server", startedAt: null as number | null },
        ...WorkerRegistry.entries().map((entry) => ({
          pid: entry.pid,
          role: "session-worker",
          label: entry.sessionID,
          startedAt: entry.startedAt as number | null,
        })),
      ]
      const sample = yield* Effect.promise(() => ProcessCommit.sample(targets.map((target) => target.pid)))
      const byPid = new Map(sample.readings.map((reading) => [reading.pid, reading.bytes]))
      const processes = targets.map((target) => ({ ...target, bytes: byPid.get(target.pid) ?? null }))
      return {
        measuredAt: Date.now(),
        metric: sample.metric,
        host: report.memory,
        server: {
          pid: process.pid,
          rssBytes: usage.rss,
          heapTotalBytes: usage.heapTotal,
          heapUsedBytes: usage.heapUsed,
          externalBytes: usage.external,
          arrayBuffersBytes: usage.arrayBuffers ?? 0,
          bytes: processes[0]?.bytes ?? null,
        },
        processes,
        note:
          sample.unavailable ??
          "Session workers are measured from outside the process (commit on Windows, RSS on Linux); a listed pid that could not be read shows a null, never a zero.",
      }
    })

    const resources = Effect.fn("GlobalHttpApi.resources")(function* () {
      const base = (yield* config.getGlobal()) as Record<string, unknown>
      const merged = (yield* ConfigStoreWrite.overlay(base)) as { local_model_catalog?: ConfigLocalModelCatalog.Info }
      const [pressure, localModel] = yield* Effect.all(
        [storage.pressure(), localModels.status(merged.local_model_catalog)],
        { concurrency: "unbounded" },
      )
      return yield* Effect.promise(() => ResourceUsage.collect({ pressure, localModel }))
    })

    const event = Effect.fn("GlobalHttpApi.event")(function* () {
      return yield* eventResponse()
    })

    const configGet = Effect.fn("GlobalHttpApi.configGet")(function* () {
      const base = (yield* config.getGlobal()) as Record<string, unknown>
      return Schema.decodeUnknownSync(ConfigV2.Info)(yield* ConfigStoreWrite.overlay(base, "settings"))
    })

    const configUpdate = Effect.fn("GlobalHttpApi.configUpdate")(function* (ctx) {
      return yield* mutateConfig({ request: ctx.request, payload: ctx.payload, readView: "global" })
    })

    const dispose = Effect.fn("GlobalHttpApi.dispose")(function* () {
      yield* disposeAllInstancesAndEmitGlobalDisposed()
      return true
    })

    return handlers
      .handle("health", health)
      .handleRaw("event", event)
      .handle("configGet", configGet)
      .handle("configUpdate", configUpdate)
      .handle("dispose", dispose)
      .handle("discovery", discovery)
      .handle("instance.pressure.get", pressure)
      .handle("process.memory.get", memoryLayout)
      .handle("resources", resources)
      .handle("identityBackup", identityBackup)
      .handle("identityRestore", identityRestore)
  }),
)
