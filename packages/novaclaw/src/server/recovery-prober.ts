export * as RecoveryProber from "./recovery-prober"

import { Effect, Layer, type LayerMap } from "effect"
import type { HttpClient } from "effect/unstable/http"
import { AbsolutePath } from "@novaclaw/core/schema"
import { Catalog } from "@novaclaw/core/catalog"
import { ConfigProviderConnection } from "@novaclaw/core/config/provider-connection"
import { Location } from "@novaclaw/core/location"
import type { LocationError, LocationServices } from "@novaclaw/core/location-services"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { ProviderRecovery } from "@novaclaw/core/session/runner/provider-recovery"
import { RecoveryCadence } from "@novaclaw/core/session/runner/recovery-cadence"
import type { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { probeCompletionWithAffinity, probeTarget, type ProbeWire } from "./routes/instance/httpapi/handlers/provider"

export const TICK_MS = 15_000

export const ENDPOINT_MIN_INTERVAL_MS = ProviderRecovery.BASE_DELAY_MS

export interface Dependencies {
  readonly client: HttpClient.HttpClient
  readonly settings: Pick<SettingsConfigStore.Interface, "all" | "set" | "update">
  readonly locations: LayerMap.LayerMap<Location.Ref, LocationServices, LocationError>
  readonly directories: () => Effect.Effect<readonly string[]>
  readonly completionTimeoutMs?: number
  readonly tickMs?: number
}

interface Target {
  readonly origin: string
  readonly baseURL: string
  readonly modelID: string
  readonly wire: ProbeWire
  readonly headers: Record<string, string>
}

const originOf = (baseURL: string): string => {
  try {
    return new URL(baseURL).origin
  } catch {
    return baseURL
  }
}

export const start = (deps: Dependencies): Effect.Effect<never> => {
  const lastProbedAt = new Map<string, number>()

  const resolve = (route: RecoveryCadence.DueRoute): Effect.Effect<Target | undefined> =>
    Effect.gen(function* () {
      const providerID = ProviderV2.ID.make(route.providerID)
      const modelID = ModelV2.ID.make(route.id)
      for (const directory of yield* deps.directories()) {
        const scope = deps.locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))
        const found = yield* Effect.gen(function* () {
          const entry = yield* Catalog.Service.use((c) => c.provider.get(providerID))
          const savedModel = yield* Catalog.Service.use((c) => c.model.get(providerID, modelID))
          return { entry, savedModel }
        }).pipe(Effect.provide(scope), Effect.orElseSucceed(() => undefined))
        if (found?.savedModel === undefined) continue
        const target = probeTarget({ entry: found.entry, savedModel: found.savedModel })
        if (target.baseURL === undefined) continue
        return {
          origin: originOf(target.baseURL),
          baseURL: target.baseURL,
          modelID: found.savedModel.api?.id ?? route.id,
          wire: target.wire,
          headers: target.authHeaders,
        }
      }
      return undefined
    })

  return RecoveryCadence.runCadence({
    read: () =>
      Effect.map(deps.settings.all(), (all) => ProviderRecovery.decode(all["provider_recovery"]) as ProviderRecovery.State),
    probe: (route) =>
      Effect.gen(function* () {
        const target = yield* resolve(route)
        if (target === undefined) return { kind: "gone" as const }
        const now = Date.now()
        const earlyUntil = RecoveryCadence.endpointDeferral(lastProbedAt.get(target.origin), now, ENDPOINT_MIN_INTERVAL_MS)
        if (earlyUntil !== undefined) return { kind: "deferred" as const, until: earlyUntil }
        lastProbedAt.set(target.origin, now)
        const completion = yield* probeCompletionWithAffinity(deps.client, {
          baseURL: target.baseURL,
          modelID: ModelV2.ID.make(target.modelID),
          wire: target.wire,
          headers: target.headers,
          settings: deps.settings,
          timeoutMs: deps.completionTimeoutMs ?? ConfigProviderConnection.DEFAULT_COMPLETION_TIMEOUT_MS,
        })
        if (completion.probe.kind === "ok") return { kind: "ok" as const }
        return {
          kind: "failed" as const,
          reason: `${completion.probe.status}: ${completion.probe.detail}`,
          ...(ProviderRecovery.isRateLimit(completion.probe.httpStatus) ? { rateLimited: true as const } : {}),
        }
      }),
    apply: (route, outcome, at) =>
      deps.settings
        .update("provider_recovery", (current) =>
          RecoveryCadence.settled(ProviderRecovery.decode(current), route, outcome, at, Math.random()),
        )
        .pipe(Effect.ignore),
    now: () => Date.now(),
    tickMs: deps.tickMs ?? TICK_MS,
  })
}
