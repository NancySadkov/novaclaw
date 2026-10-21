export * as ModelNames from "./model-names"

import { providerIdForUrl } from "@novaclaw/schema/endpoint"


export const foldName = (name: string): string => name.trim().toLowerCase()

export interface ModelNameHolder {
  readonly modelID: string
}

type NamedCatalog = Readonly<Record<string, { readonly name?: unknown } | undefined>>

export const holderOfName = (
  models: NamedCatalog | undefined,
  self: ModelNameHolder,
  wanted: string,
): ModelNameHolder | undefined => {
  const folded = foldName(wanted)
  if (folded === "") return undefined
  for (const [modelID, model] of Object.entries(models ?? {})) {
    if (modelID === self.modelID) continue
    if (typeof model?.name === "string" && foldName(model.name) === folded) return { modelID }
  }
  return undefined
}

export const takenNames = (models: NamedCatalog | undefined): ReadonlySet<string> => {
  const taken = new Set<string>()
  for (const model of Object.values(models ?? {})) {
    if (typeof model?.name === "string" && foldName(model.name) !== "") taken.add(foldName(model.name))
  }
  return taken
}

export const uniqueName = (taken: ReadonlySet<string>, base: string): string => {
  if (!taken.has(foldName(base))) return base
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base} (${suffix})`
    if (!taken.has(foldName(candidate))) return candidate
  }
}

const originOf = (url: string): string | undefined => {
  try {
    return new URL(url).origin.toLowerCase()
  } catch {
    return undefined
  }
}

export interface EndpointPeerClaim {
  readonly name: string
  readonly slots: number | undefined
}

type PeerCatalog = Readonly<
  Record<string, { readonly name?: unknown; readonly url?: unknown; readonly api?: { readonly url?: unknown } } | undefined>
>

type PeerDevices = Readonly<
  Record<string, { readonly endpoints?: readonly string[]; readonly concurrency?: unknown }>
>

const declaredConcurrencyForOrigin = (devices: PeerDevices, origin: string): number | undefined => {
  for (const id of Object.keys(devices).sort()) {
    const device = devices[id]!
    if (
      (device.endpoints ?? []).some((endpoint) => originOf(endpoint) === origin) &&
      typeof device.concurrency === "number"
    )
      return device.concurrency
  }
  return undefined
}

const entryUrl = (model: PeerCatalog[string]): string => {
  if (typeof model?.url === "string") return model.url
  return typeof model?.api?.url === "string" ? model.api.url : ""
}

export const endpointPeerClaims = (input: {
  readonly models: PeerCatalog | undefined
  readonly devices: PeerDevices | undefined
  readonly self: ModelNameHolder
  readonly url: string
}): readonly EndpointPeerClaim[] => {
  const origin = originOf(input.url)
  if (origin === undefined) return []
  const peers: EndpointPeerClaim[] = []
  for (const [modelID, model] of Object.entries(input.models ?? {})) {
    if (modelID === input.self.modelID) continue
    const url = entryUrl(model)
    if (originOf(url) !== origin) continue
    const own = input.devices?.[`${providerIdForUrl(url, modelID)}/${modelID}`]
    const ownSlots = typeof own?.concurrency === "number" ? own.concurrency : undefined
    peers.push({
      name: typeof model?.name === "string" && model.name.trim() !== "" ? model.name : modelID,
      slots: ownSlots ?? declaredConcurrencyForOrigin(input.devices ?? {}, origin),
    })
  }
  return peers.sort((a, b) => foldName(a.name).localeCompare(foldName(b.name)))
}
