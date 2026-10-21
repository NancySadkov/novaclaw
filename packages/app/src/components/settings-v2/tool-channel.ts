
export type ToolChannel = "native" | "prompted"

export type ChannelSource =
  | "configured"
  /** The capability probe measured it. */
  | "measured"
  /** Nobody has said anything, so the protocol's own channel applies. */
  | "default"

export interface ChannelStatus {
  readonly channel: ToolChannel
  readonly source: ChannelSource
  readonly rationale?: string
  readonly measuredAt?: number
  readonly overriddenMeasurement?: { readonly channel: ToolChannel; readonly rationale?: string }
  readonly inconclusive?: "chat-only" | "unknown"
  readonly movedFrom?: string
}

interface StoredMeasurement {
  readonly choice?: unknown
  readonly rationale?: unknown
  readonly measuredAt?: unknown
  readonly endpoint?: unknown
}

export interface ConfigLike {
  readonly provider_capability?: Readonly<Record<string, StoredMeasurement>>
  readonly models?: Readonly<Record<string, { readonly request?: { readonly body?: unknown } }>>
}

const channelOf = (value: unknown): ToolChannel | undefined =>
  value === "native" || value === "prompted" ? value : undefined

export const configuredChannel = (config: ConfigLike | undefined, _providerID: string, modelID: string) => {
  const body = config?.models?.[modelID]?.request?.body
  if (typeof body !== "object" || body === null) return undefined
  return channelOf((body as Record<string, unknown>)["toolChannel"])
}

const sameEndpoint = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "")

export const status = (
  config: ConfigLike | undefined,
  providerID: string,
  modelID: string,
  currentEndpoint?: string,
): ChannelStatus => {
  const configured = configuredChannel(config, providerID, modelID)
  const stored = config?.provider_capability?.[`${providerID}/${modelID}`]
  const measured = channelOf(stored?.choice)
  const rationale = typeof stored?.rationale === "string" && stored.rationale.length > 0 ? stored.rationale : undefined
  const measuredAt = typeof stored?.measuredAt === "number" ? stored.measuredAt : undefined
  const inconclusive = stored?.choice === "chat-only" || stored?.choice === "unknown" ? stored.choice : undefined
  const measuredEndpoint = typeof stored?.endpoint === "string" && stored.endpoint.length > 0 ? stored.endpoint : undefined
  const moved =
    measuredEndpoint !== undefined && currentEndpoint !== undefined && !sameEndpoint(measuredEndpoint, currentEndpoint)
      ? measuredEndpoint
      : undefined

  if (configured !== undefined)
    return {
      channel: configured,
      source: "configured",
      ...(measured !== undefined && measured !== configured && moved === undefined
        ? { overriddenMeasurement: { channel: measured, ...(rationale === undefined ? {} : { rationale }) } }
        : {}),
      ...(moved === undefined ? {} : { movedFrom: moved }),
      ...(inconclusive === undefined || moved !== undefined ? {} : { inconclusive }),
    }

  if (measured !== undefined && moved === undefined)
    return {
      channel: measured,
      source: "measured",
      ...(rationale === undefined ? {} : { rationale }),
      ...(measuredAt === undefined ? {} : { measuredAt }),
    }

  return {
    channel: "native",
    source: "default",
    ...(moved === undefined ? {} : { movedFrom: moved }),
    ...(inconclusive === undefined || moved !== undefined ? {} : { inconclusive }),
    ...(rationale === undefined || moved !== undefined ? {} : { rationale }),
    ...(measuredAt === undefined ? {} : { measuredAt }),
  }
}
