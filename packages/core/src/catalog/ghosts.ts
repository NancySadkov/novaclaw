export * as CatalogGhosts from "./ghosts"

import { Effect } from "effect"
import { AgentConfigStore } from "../agent-config-store"
import { CatalogStore } from "../catalog-store"
import { SettingsConfigStore } from "../settings-config-store"
import { ProviderRecovery } from "../session/runner/provider-recovery"


export const servedRefs = (providers: Readonly<Record<string, ReadonlyArray<{ readonly models?: Record<string, unknown> }>>>): Set<string> => {
  const served = new Set<string>()
  for (const [providerID, layers] of Object.entries(providers))
    for (const layer of layers) for (const modelID of Object.keys(layer.models ?? {})) served.add(`${providerID}/${modelID}`)
  return served
}

export const ghostsAmong = (served: ReadonlySet<string>, candidates: Iterable<string>): string[] => {
  const ghosts: string[] = []
  for (const ref of candidates) if (!served.has(ref)) ghosts.push(ref)
  return ghosts
}

export const sweepAtBoot = (): Effect.Effect<
  { readonly swept: boolean; readonly report: SweepReport },
  never,
  CatalogStore.Service | AgentConfigStore.Service | SettingsConfigStore.Service
> =>
  Effect.gen(function* () {
    const catalog = yield* CatalogStore.Service
    const served = servedRefs(yield* catalog.providers())
    if (served.size === 0) return { swept: false, report: EMPTY }
    return { swept: true, report: yield* pruneGhosts() }
  })

export interface SweepReport {
  readonly agents: boolean
  readonly devices: boolean
  readonly recovery: boolean
  readonly ghosts: readonly string[]
  readonly repinned: readonly string[]
  readonly defaultCleared: boolean
}

export const EMPTY: SweepReport = {
  agents: false,
  devices: false,
  recovery: false,
  ghosts: [],
  repinned: [],
  defaultCleared: false,
}

const dropped = <V>(entries: Record<string, V>, ghosts: ReadonlySet<string>): Record<string, V> | undefined => {
  const kept = Object.entries(entries).filter(([key]) => !ghosts.has(key))
  return kept.length === Object.keys(entries).length ? undefined : Object.fromEntries(kept)
}

export const pruneGhosts = (): Effect.Effect<
  SweepReport,
  never,
  CatalogStore.Service | AgentConfigStore.Service | SettingsConfigStore.Service
> =>
  Effect.gen(function* () {
    const catalog = yield* CatalogStore.Service
    const agents = yield* AgentConfigStore.Service
    const settings = yield* SettingsConfigStore.Service

    const served = servedRefs(yield* catalog.providers())

    const currentDefault = yield* catalog.getDefault()
    const defaultCleared = currentDefault !== undefined && !served.has(currentDefault)
    if (defaultCleared) yield* catalog.clearDefault()
    const replacement = defaultCleared ? undefined : currentDefault

    const stored = yield* agents.agents()
    const repinned: string[] = []
    for (const [name, layers] of Object.entries(stored)) {
      const next = AgentConfigStore.repinModelWhere(layers, (ref) => !served.has(ref), replacement)
      if (next === undefined) continue
      yield* agents.setLayers(name, next)
      repinned.push(name)
    }

    const all = yield* settings.all()
    const recoveryState = ProviderRecovery.decode(all["provider_recovery"])
    const ghostRefs = ghostsAmong(served, [
      ...new Set([
        ...Object.keys(recoveryState),
        ...Object.keys((all["devices"] ?? {}) as Record<string, unknown>),
      ]),
    ])
    const ghostSet = new Set(ghostRefs)
    if (ghostRefs.length === 0)
      return {
        agents: repinned.length > 0,
        devices: false,
        recovery: false,
        ghosts: [],
        repinned,
        defaultCleared,
      }

    const nextRecovery = dropped(recoveryState as Record<string, ProviderRecovery.Entry>, ghostSet)
    if (nextRecovery !== undefined) yield* settings.set("provider_recovery", nextRecovery)
    const devices = (all["devices"] ?? {}) as Record<string, unknown>
    const nextDevices = dropped(devices, ghostSet)
    if (nextDevices !== undefined) yield* settings.set("devices", nextDevices)

    return {
      agents: repinned.length > 0,
      devices: nextDevices !== undefined,
      recovery: nextRecovery !== undefined,
      ghosts: ghostRefs,
      repinned,
      defaultCleared,
    }
  })
