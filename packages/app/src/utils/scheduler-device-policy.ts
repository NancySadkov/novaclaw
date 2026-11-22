
export type DeviceLocality = "local" | "lan" | "remote"

export interface DeviceConfigEntry {
  readonly endpoints?: readonly string[]
  readonly concurrency?: number
  readonly minRunMs?: number
  readonly prefillTimeoutMs?: number
  readonly locality?: DeviceLocality
}

export interface DevicePolicyDraft {
  readonly concurrency: string
  readonly minRunSeconds: string
  readonly prefillTimeoutSeconds: string
  readonly locality: "" | DeviceLocality
}

export type DevicePolicyValues =
  | {
      readonly ok: true
      readonly concurrency: number | undefined
      readonly minRunMs: number | undefined
      readonly prefillTimeoutMs: number | undefined
      readonly locality: DeviceLocality | undefined
    }
  | { readonly ok: false; readonly message: string }

export interface DevicePolicyChange {
  readonly deviceID: string
  readonly created: boolean
  readonly entry: DeviceConfigEntry
  readonly clear: readonly ("concurrency" | "minRunMs" | "prefillTimeoutMs" | "locality")[]
}

const POLICY_FIELDS = ["concurrency", "minRunMs", "prefillTimeoutMs", "locality"] as const

export const endpointOrigin = (value: string): string | undefined => {
  try {
    const url = new URL(value)
    return url.origin.toLowerCase() === value.toLowerCase() ? url.origin.toLowerCase() : undefined
  } catch {
    return undefined
  }
}

export const devicePolicyDraft = (
  entry: DeviceConfigEntry | undefined,
  fallbackMinRunMs?: number,
): DevicePolicyDraft => ({
  concurrency: entry?.concurrency === undefined ? "" : String(entry.concurrency),
  minRunSeconds:
    entry?.minRunMs === undefined
      ? fallbackMinRunMs === undefined || fallbackMinRunMs <= 0
        ? ""
        : String(Math.round(fallbackMinRunMs / 1000))
      : String(Math.round(entry.minRunMs / 1000)),
  prefillTimeoutSeconds: entry?.prefillTimeoutMs === undefined ? "" : String(Math.round(entry.prefillTimeoutMs / 1000)),
  locality: entry?.locality ?? "",
})

export const parseDevicePolicy = (draft: DevicePolicyDraft): DevicePolicyValues => {
  const concurrencyText = draft.concurrency.trim()
  let concurrency: number | undefined
  if (concurrencyText !== "") {
    const value = Number(concurrencyText)
    if (!Number.isFinite(value) || value < 1) {
      return { ok: false, message: "Concurrency must be a whole number of 1 or more." }
    }
    concurrency = Math.floor(value)
  }
  const secondsText = draft.minRunSeconds.trim()
  let minRunMs: number | undefined
  if (secondsText !== "") {
    const value = Number(secondsText)
    if (!Number.isFinite(value) || value < 0) {
      return { ok: false, message: "Time slice must be zero or more seconds." }
    }
    minRunMs = Math.round(value * 1000)
  }
  const prefillText = draft.prefillTimeoutSeconds.trim()
  let prefillTimeoutMs: number | undefined
  if (prefillText !== "") {
    const value = Number(prefillText)
    if (!Number.isFinite(value) || value < 10 || value > 1800) {
      return { ok: false, message: "Prefill timeout must be between 10 and 1800 seconds." }
    }
    prefillTimeoutMs = Math.round(value * 1000)
  }
  return {
    ok: true,
    concurrency,
    minRunMs,
    prefillTimeoutMs,
    locality: draft.locality === "" ? undefined : draft.locality,
  }
}

export const devicePolicyChange = (input: {
  readonly deviceKey: string
  readonly devices: Readonly<Record<string, DeviceConfigEntry>>
  readonly values: {
    readonly concurrency?: number
    readonly minRunMs?: number
    readonly prefillTimeoutMs?: number
    readonly locality?: DeviceLocality
  }
}): DevicePolicyChange => {
  const existing = input.devices[input.deviceKey]

  const set = {
    ...(input.values.concurrency === undefined ? {} : { concurrency: input.values.concurrency }),
    ...(input.values.minRunMs === undefined
      ? existing?.minRunMs === undefined
        ? {}
        : { minRunMs: 0 }
      : { minRunMs: input.values.minRunMs }),
    ...(input.values.prefillTimeoutMs === undefined ? {} : { prefillTimeoutMs: input.values.prefillTimeoutMs }),
    ...(input.values.locality === undefined ? {} : { locality: input.values.locality }),
  }
  const entry: DeviceConfigEntry = {
    endpoints: existing?.endpoints ?? [],
    ...set,
  }
  const clear = POLICY_FIELDS.filter(
    (field) =>
      field !== "minRunMs" &&
      (input.values as Record<string, unknown>)[field] === undefined &&
      existing?.[field] !== undefined,
  )
  return { deviceID: input.deviceKey, created: existing === undefined, entry, clear }
}
