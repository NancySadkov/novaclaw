export * as NovaGarb from "./service"

import { Context, Effect, Layer, Schema, Scope } from "effect"
import { NovaGarbEvent } from "@novaclaw/schema/novagarb-event"
import { makeGlobalNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { Offline, isLoopbackHost, hostFromUrl } from "../offline"
import { SettingsConfigStore } from "../settings-config-store"
import { NovaGarbClient } from "./client"

export type State = "off" | "connected" | "unavailable"

export interface Status {
  readonly state: State
  readonly url?: string
  readonly version?: string
  readonly reason?: string
  readonly sameComputer?: boolean
  readonly capabilities?: Readonly<Record<NovaGarbClient.Kind, NovaGarbClient.Capability>>
  readonly checkedAt: number
}

export class UnavailableError extends Schema.TaggedErrorClass<UnavailableError>()("NovaGarb.UnavailableError", {
  reason: Schema.String,
}) {}

export interface Connection {
  readonly client: NovaGarbClient.Client
  readonly status: Status
}

export interface Interface {
  readonly status: (options?: { readonly fresh?: boolean }) => Effect.Effect<Status>
  readonly ready: (kinds: readonly NovaGarbClient.Kind[]) => Effect.Effect<boolean>
  readonly whyNotReady: (kinds: readonly NovaGarbClient.Kind[]) => Effect.Effect<string>
  readonly connect: () => Effect.Effect<Connection, UnavailableError>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/NovaGarb") {}

export interface Settings {
  readonly enabled: boolean
  readonly url?: string
  readonly token?: string
}

export const readSettings = (raw: unknown): Settings => {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const url = typeof value["url"] === "string" ? value["url"].trim().replace(/\/+$/, "") : ""
  const token = typeof value["token"] === "string" ? value["token"].trim() : ""
  return { enabled: value["enabled"] === true, ...(url ? { url } : {}), ...(token ? { token } : {}) }
}

export const CONNECTED_TTL_MS = 15_000
export const RETRY_BASE_MS = 5_000
export const RETRY_MAX_MS = 5 * 60_000
const FIRST_PROBE_BUDGET_MS = 2_500

export const retryDelayMs = (failures: number) => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, failures - 1))

export const OFF_REASON = "NovaGarb is turned off in Settings."
export const NOT_RUNNING_REASON =
  "No NovaGarb is running on this computer. Start the NovaGarb app, or give the address of one in Settings."
export const NOT_ANSWERED_REASON = "NovaGarb has not answered yet. Give it a moment and call the tool again."
export const STOPPED_REASON = "The NovaGarb that ran on this computer has stopped. Start the NovaGarb app again."

export interface Dependencies {
  readonly fetch?: NovaGarbClient.FetchLike
  readonly advert?: () => NovaGarbClient.Advert | undefined
  readonly now?: () => number
}

export const layerWith = (dependencies: Dependencies = {}) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const settingsStore = yield* SettingsConfigStore.Service
      const events = yield* EventV2.Service
      const offline = yield* Offline.Service
      const scope = yield* Scope.Scope
      const now = dependencies.now ?? Date.now
      const advert = dependencies.advert ?? (() => NovaGarbClient.readAdvert())

      let cached: Status | undefined
      let cachedKey = ""
      let client: NovaGarbClient.Client | undefined
      let failures = 0
      let nextCheckAt = 0
      let probing: Promise<Status> | undefined
      let probedAdvert = ""

      const advertKey = (current: Settings) => {
        if (current.url) return ""
        const found = advert()
        return found ? `${found.url}|${found.pid}|${found.token}` : ""
      }

      const settings = settingsStore.get("novagarb").pipe(Effect.map(readSettings))

      const probe = async (current: Settings): Promise<Status> => {
        const found = current.url ? { url: current.url, token: current.token ?? "" } : advert()
        if (!found) return { state: "unavailable", reason: NOT_RUNNING_REASON, checkedAt: now() }
        const target = { url: found.url, token: found.token }
        const verdict = offline.check(target.url)
        if (!verdict.allowed) return { state: "unavailable", url: target.url, reason: verdict.message, checkedAt: now() }
        const candidate = NovaGarbClient.make(target, dependencies.fetch)
        const sameComputer = isLoopbackHost(hostFromUrl(target.url) ?? "")
        try {
          const info = await candidate.info()
          if (info.name !== "novagarb" || info.protocol !== NovaGarbClient.PROTOCOL)
            return {
              state: "unavailable",
              url: target.url,
              reason: `The program at ${target.url} is not a NovaGarb this NovaClaw can talk to (it speaks ${info.protocol ?? "something else"}; ${NovaGarbClient.PROTOCOL} is needed).`,
              checkedAt: now(),
            }
          const capabilities = await candidate.capabilities(12_000)
          client = candidate
          return {
            state: "connected",
            url: target.url,
            version: capabilities.version,
            sameComputer,
            capabilities: capabilities.capabilities,
            checkedAt: now(),
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return {
            state: "unavailable",
            url: target.url,
            reason: current.url ? message : STOPPED_REASON,
            checkedAt: now(),
          }
        }
      }

      const settle = (next: Status, key: string) =>
        Effect.gen(function* () {
          const previous = cached?.state
          cached = next
          cachedKey = key
          if (next.state === "unavailable") {
            failures += 1
            nextCheckAt = now() + retryDelayMs(failures)
          } else {
            failures = 0
            nextCheckAt = 0
          }
          if (next.state !== "connected") client = undefined
          if (previous !== next.state)
            yield* events.publish(NovaGarbEvent.StatusChanged, { state: next.state }).pipe(Effect.ignore)
          return next
        })

      const status: Interface["status"] = (options) =>
        Effect.gen(function* () {
          const current = yield* settings
          const key = JSON.stringify(current)
          if (!current.enabled) return yield* settle({ state: "off", reason: OFF_REASON, checkedAt: now() }, key)
          if (key !== cachedKey) {
            failures = 0
            nextCheckAt = 0
          } else if (cached && !options?.fresh) {
            const held = cached
            const waiting = held.state === "connected" ? now() - held.checkedAt < CONNECTED_TTL_MS : now() < nextCheckAt
            if (waiting && (held.state === "connected" || advertKey(current) === probedAdvert)) return held
          }
          probedAdvert = advertKey(current)
          const result = yield* Effect.promise(
            () =>
              (probing ??= probe(current).finally(() => {
                probing = undefined
              })),
          )
          return yield* settle(result, key)
        })

      const ready: Interface["ready"] = (kinds) =>
        Effect.gen(function* () {
          const current = yield* settings
          if (!current.enabled) {
            if (cached?.state !== "off") yield* status()
            return false
          }
          const known = cached && cachedKey === JSON.stringify(current) ? cached : undefined
          if (!known) {
            const first = yield* status().pipe(Effect.timeoutOption(FIRST_PROBE_BUDGET_MS))
            if (first._tag === "None") return false
            return kinds.some((kind) => first.value.capabilities?.[kind]?.ready === true)
          }
          const stale =
            known.state === "connected"
              ? now() - known.checkedAt >= CONNECTED_TTL_MS
              : now() >= nextCheckAt || advertKey(current) !== probedAdvert
          if (stale) yield* status().pipe(Effect.forkIn(scope))
          return kinds.some((kind) => known.capabilities?.[kind]?.ready === true)
        })

      const connect: Interface["connect"] = () =>
        Effect.gen(function* () {
          const current = yield* status()
          if (current.state !== "connected" || !client)
            return yield* new UnavailableError({ reason: current.reason ?? NOT_RUNNING_REASON })
          return { client, status: current }
        })

      const whyNotReady: Interface["whyNotReady"] = (kinds) =>
        Effect.gen(function* () {
          const current = yield* settings
          if (!current.enabled) return OFF_REASON
          const known = cached && cachedKey === JSON.stringify(current) ? cached : undefined
          if (!known) return NOT_ANSWERED_REASON
          if (known.state !== "connected") return known.reason ?? NOT_RUNNING_REASON
          const reasons = kinds.flatMap((kind) => {
            const reason = known.capabilities?.[kind]?.reason
            return reason ? [reason] : []
          })
          return reasons.length > 0 ? [...new Set(reasons)].join(" ") : "NovaGarb is running but cannot do this right now."
        })

      return Service.of({ status, ready, whyNotReady, connect })
    }),
  )

export const layer = layerWith()

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [SettingsConfigStore.node, EventV2.node, Offline.node],
})
