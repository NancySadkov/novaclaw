export * as ProviderReach from "./provider-reach"

import { Effect } from "effect"
import { Offline } from "./offline"


export type Verdict = "ok" | "unreachable" | "blocked" | "unknown"

export interface Reach {
  readonly verdict: Verdict
  readonly ms?: number
  readonly detail?: string
}

export const TIMEOUT_MS = 4_000

const looksBlocked = (error: unknown): boolean => {
  const text = String(
    (error as { cause?: unknown })?.cause ?? (error as { message?: unknown })?.message ?? error ?? "",
  )
  return text.includes("EgressBlocked") || text.includes("offline")
}

export const probe = (input: {
  readonly url: string
  readonly fetcher: (url: string, signal: AbortSignal) => Promise<{ readonly ok: boolean; readonly status: number }>
  readonly now?: () => number
  readonly timeoutMs?: number
}): Effect.Effect<Reach> =>
  Effect.promise(async () => {
    const now = input.now ?? Date.now
    const started = now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? TIMEOUT_MS)
    try {
      const response = await input.fetcher(input.url, controller.signal)
      const ms = now() - started
      return response.ok || response.status > 0
        ? { verdict: "ok" as const, ms }
        : { verdict: "unknown" as const, detail: "no status from the transport" }
    } catch (error) {
      if (looksBlocked(error)) return { verdict: "blocked" as const, detail: "offline mode refused this egress" }
      const detail = String((error as { message?: unknown })?.message ?? error).slice(0, 200)
      return controller.signal.aborted
        ? { verdict: "unreachable" as const, detail: `no answer within ${input.timeoutMs ?? TIMEOUT_MS} ms` }
        : { verdict: "unreachable" as const, detail }
    } finally {
      clearTimeout(timer)
    }
  })

export const blockedByPolicy = (policy: Offline.Policy, url: string): boolean => {
  if (!policy.enabled) return false
  const host = Offline.hostFromUrl(url)
  if (host === undefined) return false
  if (Offline.isLoopbackHost(host)) return false
  return !policy.allowedHosts.has(host)
}

export interface Target {
  readonly name: string
  readonly baseURL?: string
}

export const targetOf = (input: {
  readonly model: string | undefined
  readonly models?: Readonly<Record<string, { readonly url?: string | undefined }>>
  readonly presets: Readonly<Record<string, { readonly baseURL?: string | undefined }>>
}): Target | undefined => {
  const model = input.model?.trim()
  if (!model) return undefined
  const slash = model.indexOf("/")
  const name = slash === -1 ? model : model.slice(0, slash)
  if (!name) return undefined
  const id = slash === -1 ? undefined : model.slice(slash + 1)
  const authored = id === undefined ? undefined : input.models?.[id]?.url
  const baseURL =
    authored !== undefined && authored !== "" ? authored : input.presets[name]?.baseURL
  return baseURL === undefined || baseURL === "" ? { name } : { name, baseURL }
}

