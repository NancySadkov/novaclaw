import type { Event } from "@novaclaw/sdk/v2/client"
import { createSimpleContext } from "@novaclaw/ui/context"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { makeEventListener } from "@solid-primitives/event-listener"
import { type Accessor, batch, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { createSdkForServer } from "@/utils/server"
import { useLanguage } from "./language"
import { usePlatform } from "./platform"
import { ServerConnection, useServer } from "./server"
import { createRefCountMap } from "@/utils/refcount"
import { useGlobal } from "./global"
import { ServerScope } from "@/utils/server-scope"
import { streamHeartbeatMs, streamRetryDelayMs, STREAM_HEARTBEAT_MS } from "@/utils/reconnect-schedule"
import { useSupervisorPhase } from "@/hooks/use-supervisor-phase"
import { runReconnectingStream, waitForStreamRetry } from "./reconnect-stream"
import { enqueueEvent, EventBacklogOverflowError } from "./global-sync/event-backlog"

const isAbortError = (error: unknown) =>
  error !== null && typeof error === "object" && "name" in error && error.name === "AbortError"

const isStreamClosed = (error: unknown, signal?: AbortSignal) => isAbortError(error) || signal?.aborted === true
type QueuedServerEvent = { directory: string; payload: Event }

export type ServerStreamStatus = "idle" | "connecting" | "connected" | "reconnecting"

type ReconnectRecovery = (signal?: AbortSignal) => Promise<void>

export function createReconnectRecoveryBarrier() {
  const recoveries = new Set<ReconnectRecovery>()
  return {
    register(recovery: ReconnectRecovery) {
      recoveries.add(recovery)
      return () => recoveries.delete(recovery)
    },
    async run(signal?: AbortSignal) {
      const results = await Promise.allSettled(
        [...recoveries].map((recovery) => Promise.resolve().then(() => recovery(signal))),
      )
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected")
      if (failures.length)
        throw new AggregateError(
          failures.map((failure) => failure.reason),
          "reconnect recovery failed",
        )
    },
  }
}


export function resumeStreamAfterPageShow(event: PageTransitionEvent, start: () => unknown) {
  if (!event.persisted) return
  start()
}

function createServerSdkContextBase(server: ServerConnection.Any, scope: ServerScope) {
  const platform = usePlatform()
  const { phase: supervisorPhase } = useSupervisorPhase()
  const abort = new AbortController()

  let startWindow: AbortController | undefined
  let lastPhase: string | undefined
  createEffect(() => {
    const current = supervisorPhase()?.phase
    const previous = lastPhase
    lastPhase = current
    if (current === "starting" && previous !== "starting") startWindow = new AbortController()
    if (current === "running" && previous !== "running") {
      startWindow?.abort()
      attempt?.abort()
    }
  })

  const eventFetch = (() => {
    if (!platform.fetch || !server) return
    try {
      const url = new URL(server.http.url)
      const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1"
      if (url.protocol === "http:" && !loopback) return platform.fetch
    } catch {
      return
    }
  })()

  const eventSdk = createSdkForServer({
    signal: abort.signal,
    fetch: eventFetch,
    server: server.http,
  })
  const emitter = createGlobalEmitter<{
    [key: string]: Event
  }>()

  type Queued = QueuedServerEvent
  const FLUSH_FRAME_MS = 16
  const STREAM_YIELD_MS = 8

  let queue: Queued[] = []
  let buffer: Queued[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = 0

  const flush = () => {
    if (timer) clearTimeout(timer)
    timer = undefined

    if (queue.length === 0) return

    const events = queue
    queue = buffer
    buffer = events
    queue.length = 0

    last = Date.now()
    batch(() => {
      events.forEach((event) => emitter.emit(event.directory, event.payload))
    })

    buffer.length = 0
  }

  const schedule = () => {
    if (timer) return
    const elapsed = Date.now() - last
    timer = setTimeout(flush, Math.max(0, FLUSH_FRAME_MS - elapsed))
  }

  const [streamStatus, setStreamStatus] = createSignal<ServerStreamStatus>("idle")
  const [reconnectAttemptNumber, setReconnectAttemptNumber] = createSignal(0)
  const reconnectRecovery = createReconnectRecoveryBarrier()

  let streamErrorLogged = false
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  let attempt: AbortController | undefined
  let runAbort: AbortController | undefined
  let run: Promise<void> | undefined
  let started = false
  let generation = 0
  const HEARTBEAT_TIMEOUT_MS = STREAM_HEARTBEAT_MS
  let lastEventAt = Date.now()
  let heartbeat: ReturnType<typeof setTimeout> | undefined
  const resetHeartbeat = (timeoutMs: number = HEARTBEAT_TIMEOUT_MS) => {
    lastEventAt = Date.now()
    if (heartbeat) clearTimeout(heartbeat)
    heartbeat = setTimeout(() => {
      attempt?.abort()
    }, timeoutMs)
  }
  const clearHeartbeat = () => {
    if (!heartbeat) return
    clearTimeout(heartbeat)
    heartbeat = undefined
  }

  const start = () => {
    if (started) return run
    started = true
    setReconnectAttemptNumber(0)
    setStreamStatus((s) => (s === "connected" ? s : "connecting"))
    const active = ++generation
    const lifecycle = new AbortController()
    runAbort = lifecycle
    const previous = run
    const current = (async () => {
      if (previous) await previous
      const abortListeners = new WeakMap<AbortController, () => void>()
      let yielded = Date.now()
      await runReconnectingStream({
        active: () => !abort.signal.aborted && started && generation === active,
        open: async (signal) => {
          const events = await eventSdk.global.event({
            signal,
            sseMaxRetryAttempts: 1,
            onSseError: (error) => {
              if (isStreamClosed(error, signal)) return
              if (streamErrorLogged) return
              streamErrorLogged = true
              console.error("[global-sdk] event stream error", {
                url: server.http.url,
                fetch: eventFetch ? "platform" : "webview",
                starting: supervisorPhase()?.phase === "starting",
                error,
              })
            },
          })
          yielded = Date.now()
          resetHeartbeat()
          return events.stream
        },
        recover: (signal) => reconnectRecovery.run(signal),
        accept: async (event) => {
          resetHeartbeat()
          streamErrorLogged = false
          if (event.payload.type !== "sync" && event.payload.type !== "server.heartbeat") {
            const directory = event.directory ?? "global"
            const payload = event.payload as Event
            try {
              enqueueEvent(queue, { directory, payload })
            } catch (error) {
              if (!(error instanceof EventBacklogOverflowError)) throw error
              queue.length = 0
              buffer.length = 0
              if (timer) clearTimeout(timer)
              timer = undefined
              throw error
            }
            schedule()
          }

          if (Date.now() - yielded < STREAM_YIELD_MS) return
          yielded = Date.now()
          await wait(0)
        },
        state: (status, displayAttempt) => {
          batch(() => {
            setReconnectAttemptNumber(displayAttempt)
            setStreamStatus(status)
          })
        },
        attemptStarted: (controller) => {
          attempt = controller
          resetHeartbeat(streamHeartbeatMs(supervisorPhase()?.phase === "starting"))
          const onAbort = () => controller.abort()
          abortListeners.set(controller, onAbort)
          abort.signal.addEventListener("abort", onAbort)
        },
        attemptFinished: (controller) => {
          const onAbort = abortListeners.get(controller)
          if (onAbort) abort.signal.removeEventListener("abort", onAbort)
          abortListeners.delete(controller)
          if (attempt === controller) attempt = undefined
          clearHeartbeat()
        },
        failed: (error, signal) => {
          if (error instanceof EventBacklogOverflowError) return
          if (!isStreamClosed(error, signal) && !streamErrorLogged) {
            streamErrorLogged = true
            console.error("[global-sdk] event stream failed", {
              url: server.http.url,
              fetch: eventFetch ? "platform" : "webview",
              starting: supervisorPhase()?.phase === "starting",
              error,
            })
          }
        },
        wait: (ms, signal) => waitForStreamRetry(ms, signal ?? lifecycle.signal),
        delay: (failure) => streamRetryDelayMs({ attempt: failure, starting: supervisorPhase()?.phase === "starting" }),
        retryNow: () => startWindow?.signal,
      })
    })().finally(() => {
      if (run !== current) return
      run = undefined
      flush()
    })
    run = current
    return run
  }

  const stop = () => {
    started = false
    generation++
    runAbort?.abort()
    attempt?.abort()
    clearHeartbeat()
    setStreamStatus("idle")
    setReconnectAttemptNumber(0)
  }

  onMount(() => {
    makeEventListener(window, "pagehide", stop)
    makeEventListener(window, "pageshow", (event) => resumeStreamAfterPageShow(event, start))
    makeEventListener(document, "visibilitychange", () => {
      if (document.visibilityState !== "visible") return
      if (!started) return
      if (Date.now() - lastEventAt < HEARTBEAT_TIMEOUT_MS) return
      attempt?.abort()
    })
  })

  onCleanup(() => {
    stop()
    abort.abort()
    flush()
  })

  const sdk = createSdkForServer({
    server: server.http,
    fetch: platform.fetch,
    throwOnError: true,
  })

  return {
    server,
    scope,
    url: server.http.url,
    client: sdk,
    streamStatus,
    reconnectAttempt: reconnectAttemptNumber,
    reconnectRecovery: {
      register: reconnectRecovery.register,
    },
    event: {
      on: emitter.on.bind(emitter),
      listen: emitter.listen.bind(emitter),
      start,
    },
    createClient(opts: Omit<Parameters<typeof createSdkForServer>[0], "server" | "fetch">) {
      return createSdkForServer({
        server: server.http,
        fetch: platform.fetch,
        ...opts,
      })
    },
  }
}

type ServerSDKBase = ReturnType<typeof createServerSdkContextBase>
export type ServerSDK = ServerSDKBase & {
  ensureDirSdkContext: (directory: string) => ReturnType<typeof createDirSdkContext>
}

export function createServerSdkContext(server: ServerConnection.Any, scope: ServerScope): ServerSDK {
  const sdk = createServerSdkContextBase(server, scope)
  return Object.assign(sdk, {
    ensureDirSdkContext: createRefCountMap((dir) => createDirSdkContext(dir, sdk)),
  })
}

export const { use: useServerSDK, provider: ServerSDKProvider } = createSimpleContext({
  name: "ServerSDK",
  init: (props: { server?: Accessor<ServerConnection.Any | undefined> }) => {
    const global = useGlobal()
    const language = useLanguage()
    const server = useServer()

    return createMemo<ServerSDK>(() => {
      const conn = props.server?.() ?? server.current
      if (!conn) throw new Error(language.t("error.serverSDK.noServerAvailable"))
      return global.ensureServerCtx(conn).sdk
    })
  },
})

type SDKEventMap = {
  [key in Event["type"]]: Extract<Event, { type: key }>
}

function createDirSdkContext(directory: string, serverSDK: ServerSDKBase) {
  const client = serverSDK.createClient({
    directory,
    throwOnError: true,
  })

  const emitter = createGlobalEmitter<SDKEventMap>()

  const unsub = serverSDK.event.on(directory, (event) => {
    emitter.emit(event.type, event)
  })
  onCleanup(unsub)

  return {
    scope: serverSDK.scope,
    directory,
    client,
    event: emitter,
    get url() {
      return serverSDK.url
    },
    createClient(opts: Parameters<typeof serverSDK.createClient>[0]) {
      return serverSDK.createClient(opts)
    },
  }
}
