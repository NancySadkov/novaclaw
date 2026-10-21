export * as ProviderSession from "./provider-session"

import { Effect } from "effect"
import { InstallationVersion } from "../../installation/version"
import { SettingsConfigStore } from "../../settings-config-store"
import { endpointKey } from "./endpoint"


export const FALLBACK_AFFINITY_HEADER = "x-session-id"

export const SESSIONLESS_ID = "novaclaw-sessionless"

const MAX_SESSION_BYTES = 256

const MISSING_SESSION = /MissingSessionID|missing\s+[A-Za-z0-9_-]*session[A-Za-z0-9_-]*\s+and\s+cannot\s+be\s+routed/i

const NAMED_HEADER = /missing\s+([A-Za-z0-9_-]+)\s+and\s+cannot\s+be\s+routed/i

export const rejectsMissingSession = (message: string): boolean => MISSING_SESSION.test(message)

export const requiredHeaderFrom = (message: string): string | undefined => message.match(NAMED_HEADER)?.[1]

const affinityId = (sessionID: string | undefined): string => {
  const trimmed = sessionID?.trim()
  if (trimmed === undefined || trimmed === "") return SESSIONLESS_ID
  const bytes = new TextEncoder().encode(trimmed)
  if (bytes.byteLength <= MAX_SESSION_BYTES) return trimmed
  return new TextDecoder().decode(bytes.slice(0, MAX_SESSION_BYTES))
}

const affinityHeaders = new Map<string, string>()

export const rememberAffinity = (url: string | undefined, header: string): void => {
  const key = endpointKey(url)
  if (key !== undefined) affinityHeaders.set(key, header)
}

export const isAffinityKnown = (url: string | undefined): boolean => {
  const key = endpointKey(url)
  return key !== undefined && affinityHeaders.has(key)
}

export const affinityHeaderFor = (url: string | undefined, persisted: string | undefined): string | undefined => {
  const key = endpointKey(url)
  if (key === undefined) return persisted
  return affinityHeaders.get(key) ?? persisted
}

export const storedAffinityHeader = (
  settings: Pick<SettingsConfigStore.Interface, "all" | "set">,
  url: string | undefined,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const key = endpointKey(url)
    if (key === undefined) return undefined
    const all = yield* settings.all().pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          process.stderr.write(
            `[stage] mark:affinity-store-failed at=${Date.now()} pid=${process.pid} key=${key} cause=${JSON.stringify(
              String(cause).slice(0, 120),
            )}\n`,
          )
          return {} as Record<string, unknown>
        }),
      ),
    )
    const stored = all["provider_session_affinity"]
    const persisted = typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>)[key] : undefined
    const resolved = affinityHeaderFor(url, typeof persisted === "string" ? persisted : undefined)
    if (resolved === undefined) {
      process.stderr.write(
        `[stage] mark:affinity-miss at=${Date.now()} pid=${process.pid} key=${JSON.stringify(key)}` +
          ` inStore=${String(key in ((stored as Record<string, unknown> | undefined) ?? {}))}` +
          ` storeKeys=${JSON.stringify(Object.keys(all).slice(0, 12))}` +
          ` learnedKeys=${JSON.stringify([...affinityHeaders.keys()].slice(0, 12))}\n`,
      )
    }
    return resolved
  })

export const persistAffinityHeader = (
  settings: Pick<SettingsConfigStore.Interface, "all" | "set">,
  url: string | undefined,
  header: string,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const key = endpointKey(url)
    if (key === undefined) return
    const all = yield* settings.all().pipe(Effect.orElseSucceed(() => ({}) as Record<string, unknown>))
    const current = all["provider_session_affinity"]
    const rows = typeof current === "object" && current !== null ? (current as Record<string, unknown>) : {}
    yield* settings.set("provider_session_affinity", { ...rows, [key]: header }).pipe(Effect.ignore)
  })

export const clearAffinity = (): void => affinityHeaders.clear()

export const headersFor = (input: {
  readonly header: string | undefined
  readonly sessionID: string | undefined
}): Record<string, string> | undefined =>
  input.header === undefined
    ? undefined
    : {
        [input.header]: affinityId(input.sessionID),
        "user-agent": `novaclaw/${InstallationVersion}`,
      }
