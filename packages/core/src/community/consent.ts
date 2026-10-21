export * as CommunityConsent from "./consent"

import { Context, Effect, Layer } from "effect"
import { readRowsSync } from "#sqlite"
import { DatabasePath } from "../database/db-path"
import { Offline } from "../offline"
import { makeGlobalNode } from "../effect/app-node"

export interface Gate {
  readonly consented: boolean
  readonly enabled: boolean
  readonly airgap: boolean
}

export type Refusal = "never_consented" | "switched_off" | "airgap"

export function resolveGate(input: {
  readonly config: unknown
  readonly policy: { readonly enabled: boolean }
}): Gate {
  const community = (input.config as { community?: { consented?: unknown; enabled?: unknown } } | undefined)?.community
  return {
    consented: community?.consented === true,
    enabled: community?.enabled !== false,
    airgap: input.policy.enabled === true,
  }
}

export function refusals(gate: Gate): ReadonlyArray<Refusal> {
  const out: Refusal[] = []
  if (!gate.consented) out.push("never_consented")
  // ⚠️ Only meaningful once consented — an unasked user has not "switched it off", and reporting
  // that would be a second wrong instruction.
  else if (!gate.enabled) out.push("switched_off")
  if (gate.airgap) out.push("airgap")
  return out
}

export const participates = (gate: Gate): boolean => refusals(gate).length === 0


let live: { readonly read: () => unknown; readonly gate: Gate; readonly config: unknown } | undefined

export function install(read: () => unknown, policy: { readonly enabled: boolean }): Gate {
  const stored = read()
  if (stored === undefined && live !== undefined) return live.gate
  const gate = resolveGate({ config: stored, policy })
  live = { read, gate, config: stored }
  return gate
}

export function reload(policy: { readonly enabled: boolean }): Gate {
  const read = live?.read ?? (() => readStoreConsent(DatabasePath.path()))
  const raw = read()
  const gate = resolveGate({ config: raw, policy })
  live = { read, gate, config: raw }
  return gate
}

export function applied(community: unknown, policy: { readonly enabled: boolean }): Gate {
  const config = { community }
  const gate = resolveGate({ config, policy })
  live = { read: live?.read ?? (() => readStoreConsent(DatabasePath.path())), gate, config }
  return gate
}

export function storedConfig(): unknown {
  return live?.config
}

export function currentGate(): Gate {
  const stored = live?.gate
  const airgap = Offline.currentPolicy().enabled === true
  if (stored === undefined) return { consented: false, enabled: false, airgap }
  return { ...stored, airgap }
}

export function resetGate(): void {
  live = undefined
}

export function readStoreConsent(dbFile: string): unknown {
  const rows = readRowsSync(dbFile, "SELECT key, value FROM runtime_setting WHERE key = 'community'")
  const row = rows?.[0]
  if (row === undefined) return undefined
  if (typeof row.value !== "string") return { community: row.value }
  try {
    return { community: JSON.parse(row.value) }
  } catch {
    return undefined
  }
}

export class Service extends Context.Service<Service, { readonly gate: Gate }>()(
  "@novaclaw/v2/CommunityConsent",
) {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const offline = yield* Offline.Service
    const gate = install(() => readStoreConsent(DatabasePath.path()), offline.policy)
    return Service.of({
      get gate() {
        return currentGate()
      },
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Offline.node] })
