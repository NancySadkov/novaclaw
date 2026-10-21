export * as ProviderCapabilityStore from "./provider-capability-store"

import { Context, Effect, Layer } from "effect"
import { makeGlobalNode } from "./effect/app-node"
import { ProviderCapability } from "./provider-capability"
import { SettingsConfigStore } from "./settings-config-store"


const KEY = "provider_capability"

export interface Entry {
  readonly choice: ProviderCapability.Choice
  readonly rationale: string
  readonly measuredAt: number
  readonly fingerprint: string
  readonly servedBy?: string
  readonly endpoint: string
}

export const key = (providerID: string, modelID: string) => `${providerID}/${modelID}`

export interface Interface {
  readonly get: (providerID: string, modelID: string, fingerprint: string) => Effect.Effect<Entry | undefined>
  readonly put: (providerID: string, modelID: string, entry: Entry) => Effect.Effect<void>
  readonly forgetIfMoved: (providerID: string, modelID: string, servedBy: string) => Effect.Effect<boolean>
  readonly all: () => Effect.Effect<Record<string, Entry>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/ProviderCapabilityStore") {}

const CHOICES: ReadonlySet<string> = new Set<ProviderCapability.Choice>(["native", "prompted", "chat-only", "unknown"])

const decode = (value: unknown): Entry | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const row = value as Record<string, unknown>
  if (typeof row["choice"] !== "string" || !CHOICES.has(row["choice"])) return undefined
  if (typeof row["measuredAt"] !== "number") return undefined
  if (typeof row["fingerprint"] !== "string") return undefined
  return {
    choice: row["choice"] as ProviderCapability.Choice,
    rationale: typeof row["rationale"] === "string" ? row["rationale"] : "",
    measuredAt: row["measuredAt"],
    fingerprint: row["fingerprint"],
    endpoint: typeof row["endpoint"] === "string" ? row["endpoint"] : "",
    ...(typeof row["servedBy"] === "string" && row["servedBy"].length > 0 ? { servedBy: row["servedBy"] } : {}),
  }
}

export const decodeAll = (stored: unknown): Record<string, Entry> => {
  if (typeof stored !== "object" || stored === null) return {}
  const out: Record<string, Entry> = {}
  for (const [rowKey, value] of Object.entries(stored as Record<string, unknown>)) {
    const entry = decode(value)
    if (entry !== undefined) out[rowKey] = entry
  }
  return out
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const settings = yield* SettingsConfigStore.Service

    const all = Effect.fn("ProviderCapabilityStore.all")(function* () {
      return decodeAll((yield* settings.all())[KEY])
    })

    const mutate = (change: (stored: Record<string, Entry>) => Record<string, Entry> | undefined) => {
      let changed = false
      return settings
        .update(KEY, (raw) => {
          const next = change(decodeAll(raw))
          if (next === undefined) return raw
          changed = true
          return next
        })
        .pipe(Effect.map(() => changed))
    }

    return Service.of({
      all,
      get: Effect.fn("ProviderCapabilityStore.get")(function* (
        providerID: string,
        modelID: string,
        fingerprint: string,
      ) {
        const entry = (yield* all())[key(providerID, modelID)]
        return entry?.fingerprint === fingerprint ? entry : undefined
      }),
      forgetIfMoved: Effect.fn("ProviderCapabilityStore.forgetIfMoved")(function* (
        providerID: string,
        modelID: string,
        servedBy: string,
      ) {
        const rowKey = key(providerID, modelID)
        return yield* mutate((stored) => {
          const entry = stored[rowKey]
          if (entry?.servedBy === undefined || entry.servedBy === servedBy) return undefined
          const { [rowKey]: _dropped, ...rest } = stored
          return rest
        })
      }),
      put: Effect.fn("ProviderCapabilityStore.put")(function* (providerID: string, modelID: string, entry: Entry) {
        yield* mutate((stored) => ({ ...stored, [key(providerID, modelID)]: entry }))
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [SettingsConfigStore.node] })
