export * as DeviceRegistry from "./device-registry"

import { Context, Effect, Layer } from "effect"
import { Config } from "../config"
import type { ConfigDevice } from "../config/device"
import { makeLocationNode } from "../effect/app-node"

export type EndpointMap = ReadonlyMap<string, string>

export const EMPTY_ENDPOINTS: EndpointMap = new Map()

export interface SchedulingProfile {
  readonly concurrency?: number
  readonly minRunMs?: number
  readonly prefillTimeoutMs?: number
  readonly locality?: ConfigDevice.Locality
}

export const normalizeOrigin = (url: string): string | undefined => {
  try {
    return new URL(url).origin.toLowerCase()
  } catch {
    return undefined
  }
}

export const endpointMap = (
  devices: Readonly<Record<string, { readonly endpoints: readonly string[] }>> | undefined,
): EndpointMap => {
  if (devices === undefined) return EMPTY_ENDPOINTS
  const map = new Map<string, string>()
  for (const id of Object.keys(devices).sort()) {
    for (const endpoint of devices[id]?.endpoints ?? []) {
      const origin = normalizeOrigin(endpoint)
      if (origin === undefined || map.has(origin)) continue
      map.set(origin, id)
    }
  }
  return map
}

export const declaredDeviceFor = (endpoints: EndpointMap, url: string | undefined): string | undefined => {
  if (url === undefined) return undefined
  const origin = normalizeOrigin(url)
  return origin === undefined ? undefined : endpoints.get(origin)
}

export const mergeProfiles = (
  base: SchedulingProfile | undefined,
  override: SchedulingProfile | undefined,
): SchedulingProfile | undefined => {
  if (base === undefined) return override
  if (override === undefined) return base
  return {
    concurrency: override.concurrency ?? base.concurrency,
    minRunMs: override.minRunMs ?? base.minRunMs,
    prefillTimeoutMs: override.prefillTimeoutMs ?? base.prefillTimeoutMs,
    locality: override.locality ?? base.locality,
  }
}
export const prefillTimeoutMsFor = (
  profile: SchedulingProfile | undefined,
  fallbackMs: number,
): number =>
  profile?.prefillTimeoutMs !== undefined && profile.prefillTimeoutMs > 0
    ? profile.prefillTimeoutMs
    : fallbackMs

export interface Interface {
  readonly endpoints: () => Effect.Effect<EndpointMap>
  readonly profile: (deviceID: string) => Effect.Effect<SchedulingProfile | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/DeviceRegistry") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    let signature: string | undefined
    let map: EndpointMap = EMPTY_ENDPOINTS
    let entries: Readonly<Record<string, ConfigDevice.Info>> = {}
    const refresh = Effect.fnUntraced(function* () {
      const devices = Config.latest(yield* config.entries(), "devices")
      const next = devices === undefined ? "" : JSON.stringify(devices)
      if (next !== signature) {
        signature = next
        entries = devices ?? {}
        map = endpointMap(devices)
      }
    })
    return Service.of({
      endpoints: Effect.fn("DeviceRegistry.endpoints")(function* () {
        yield* refresh()
        return map
      }),
      profile: Effect.fn("DeviceRegistry.profile")(function* (deviceID) {
        yield* refresh()
        const entry = entries[deviceID]
        return entry === undefined
          ? undefined
          : {
              concurrency: entry.concurrency,
              minRunMs: entry.minRunMs,
              prefillTimeoutMs: entry.prefillTimeoutMs,
              locality: entry.locality,
            }
      }),
    })
  }),
)

export const layerOf = (endpoints: EndpointMap, profiles: Readonly<Record<string, SchedulingProfile>> = {}) =>
  Layer.succeed(
    Service,
    Service.of({
      endpoints: () => Effect.succeed(endpoints),
      profile: (deviceID) => Effect.succeed(profiles[deviceID]),
    }),
  )

export const node = makeLocationNode({ service: Service, layer, deps: [Config.node] })
