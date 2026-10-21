import { usePlatform } from "@/context/platform"
import { ServerConnection } from "@/context/server"
import { createSdkForServer } from "./server"
import { instanceHeaders, instanceUrl } from "./instance-fetch"
import { StartupFault } from "@novaclaw/schema/startup-fault"
import { Accessor, createEffect, onCleanup } from "solid-js"
import { createStore, reconcile } from "solid-js/store"

export type ServerHealth = {
  healthy: boolean
  version?: string
  reason?: "auth"
  fault?: StartupFault.Fault
  auth?: { required: boolean; source: "stored" | "launcher" | "open" }
}

export type ServerReachability = "ok" | "rejected" | "faulted" | "unreachable"

export function serverReachability(health: ServerHealth | undefined): ServerReachability {
  if (!health) return "unreachable"
  if (health.healthy) return "ok"
  if (health.reason === "auth") return "rejected"
  if (health.fault) return "faulted"
  return "unreachable"
}

export type ConnectionErrorHeadline =
  | "app.server.none"
  | "app.server.starting"
  | "app.server.unreachable"
  | "app.server.rejected"
  | "app.server.faulted"

export type ConnectionErrorDetail =
  | "app.server.noneHint"
  | "app.server.startingHint"
  | "app.server.retrying"
  | "app.server.rejectedHint"
  | "app.server.faultedHint"
  | "app.connection.stopped.description"

export const GATE_PROBE_MS = 1_000
export const GATE_PROBE_REJECTED_MS = 15_000
export const GATE_PROBE_FAULTED_MS = 15_000
export const GATE_PROBE_STARTING_MS = 500

export function connectionErrorCopy(input: {
  readonly hasServer: boolean
  readonly reachability: ServerReachability
  readonly supervisorGaveUp: boolean
  readonly supervisorStarting: boolean
}): { headline: ConnectionErrorHeadline; detail: ConnectionErrorDetail; probeEveryMs: number } {
  if (!input.hasServer)
    return { headline: "app.server.none", detail: "app.server.noneHint", probeEveryMs: GATE_PROBE_MS }
  if (input.reachability === "faulted")
    return {
      headline: "app.server.faulted",
      detail: "app.server.faultedHint",
      probeEveryMs: GATE_PROBE_FAULTED_MS,
    }
  if (input.reachability === "rejected")
    return {
      headline: "app.server.rejected",
      detail: "app.server.rejectedHint",
      probeEveryMs: GATE_PROBE_REJECTED_MS,
    }
  if (input.supervisorGaveUp)
    return {
      headline: "app.server.unreachable",
      detail: "app.connection.stopped.description",
      probeEveryMs: GATE_PROBE_MS,
    }
  if (input.supervisorStarting)
    return {
      headline: "app.server.starting",
      detail: "app.server.startingHint",
      probeEveryMs: GATE_PROBE_STARTING_MS,
    }
  return { headline: "app.server.unreachable", detail: "app.server.retrying", probeEveryMs: GATE_PROBE_MS }
}

interface CheckServerHealthOptions {
  timeoutMs?: number
  signal?: AbortSignal
  retryCount?: number
  retryDelayMs?: number
}

const defaultTimeoutMs = 2_000
const defaultRetryCount = 2
const defaultRetryDelayMs = 100
const cacheMs = 750
const healthCache = new Map<
  string,
  { at: number; done: boolean; fetch: typeof globalThis.fetch; promise: Promise<ServerHealth> }
>()

function cacheKey(server: ServerConnection.HttpBase) {
  return `${server.url}\n${server.username ?? ""}\n${server.password ?? ""}`
}

function timeoutSignal(timeoutMs: number) {
  const timeout = (AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }).timeout
  if (timeout) {
    try {
      return {
        signal: timeout.call(AbortSignal, timeoutMs),
        clear: undefined as (() => void) | undefined,
      }
    } catch {}
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function retryable(error: unknown, signal?: AbortSignal) {
  if (signal?.aborted) return false
  if (!(error instanceof Error)) return false
  if (error.name === "AbortError" || error.name === "TimeoutError") return false
  if (error instanceof TypeError) return true
  return /network|fetch|econnreset|econnrefused|enotfound|timedout/i.test(error.message)
}

async function readPublishedFault(
  server: ServerConnection.HttpBase,
  fetcher: typeof globalThis.fetch,
): Promise<StartupFault.Fault | undefined> {
  const timeout = timeoutSignal(defaultTimeoutMs)
  try {
    const response = await fetcher(instanceUrl(server, "global/health"), {
      headers: instanceHeaders(server),
      signal: timeout.signal,
    })
    if (response.headers.get(StartupFault.HEADER) !== "1") return undefined
    return StartupFault.read(await response.json())
  } catch {
    return undefined
  } finally {
    timeout.clear?.()
  }
}

export async function checkServerHealth(
  server: ServerConnection.HttpBase,
  fetch: typeof globalThis.fetch,
  opts?: CheckServerHealthOptions,
): Promise<ServerHealth> {
  const timeout = opts?.signal ? undefined : timeoutSignal(opts?.timeoutMs ?? defaultTimeoutMs)
  const signal = opts?.signal ?? timeout?.signal
  const retryCount = opts?.retryCount ?? defaultRetryCount
  const retryDelayMs = opts?.retryDelayMs ?? defaultRetryDelayMs
  const next = (count: number, error: unknown) => {
    if (count >= retryCount || !retryable(error, signal)) return Promise.resolve({ healthy: false } as const)
    return wait(retryDelayMs * (count + 1), signal)
      .then(() => attempt(count + 1))
      .catch(() => ({ healthy: false }))
  }
  const attempt = (count: number): Promise<ServerHealth> =>
    createSdkForServer({
      server,
      fetch,
      signal,
    })
      .global.health()
      .then(async (x) => {
        if (x.error) {
          const response = (x as { response?: Response }).response
          const status = response?.status
          if (status === 401 || status === 403) return { healthy: false, reason: "auth" } as const
          if (response !== undefined) {
            const fault = await readPublishedFault(server, fetch)
            if (fault) return { healthy: false, fault } as const
          }
          return next(count, x.error)
        }
        const data = x.data as
          | {
              healthy?: boolean
              version?: string
              auth?: { required: boolean; source: "stored" | "launcher" | "open" }
            }
          | undefined
        return {
          healthy: data?.healthy === true,
          version: data?.version,
          ...(data?.auth ? { auth: data.auth } : {}),
        }
      })
      .catch((error) => next(count, error))
  return attempt(0).finally(() => timeout?.clear?.())
}

const pollMs = 10_000

export function useCheckServerHealth() {
  const platform = usePlatform()
  const fetcher = platform.fetch ?? globalThis.fetch

  return (http: ServerConnection.HttpBase) => {
    const key = cacheKey(http)
    const hit = healthCache.get(key)
    const now = Date.now()
    if (hit && hit.fetch === fetcher && (!hit.done || now - hit.at < cacheMs)) return hit.promise
    const promise = checkServerHealth(http, fetcher).finally(() => {
      const next = healthCache.get(key)
      if (!next || next.promise !== promise) return
      next.done = true
      next.at = Date.now()
    })
    healthCache.set(key, { at: now, done: false, fetch: fetcher, promise })
    return promise
  }
}

export const useServerHealth = (servers: Accessor<ServerConnection.Any[]>, enabled: Accessor<boolean>) => {
  const checkServerHealth = useCheckServerHealth()
  const [status, setStatus] = createStore({} as Record<ServerConnection.Key, ServerHealth | undefined>)

  createEffect(() => {
    if (!enabled()) {
      setStatus(reconcile({}))
      return
    }
    const list = servers()
    let dead = false

    const refresh = async () => {
      const results: Record<string, ServerHealth> = {}
      await Promise.all(
        list.map(async (conn) => {
          const key = ServerConnection.key(conn)
          const result = await checkServerHealth(conn.http)
          results[key] = result
          if (!dead) setStatus(key, result)
        }),
      )
      if (dead) return
      setStatus(reconcile(results))
    }

    void refresh()
    const id = setInterval(() => void refresh(), pollMs)
    onCleanup(() => {
      dead = true
      clearInterval(id)
    })
  })

  return status
}
