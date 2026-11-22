import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as pause } from "node:timers/promises"
import { app, utilityProcess } from "electron"
import type { Details } from "electron"
import { pollUntilHealthy } from "./health-poll"
import { getLogger } from "./logging"
import { getUserShell, loadShellEnv } from "./shell-env"
import { killTreeSync } from "@novaclaw/core/util/kill-tree"
import { StartupFaultServer } from "@novaclaw/core/startup-fault-server"
import { StartupProgress } from "@novaclaw/core/startup-progress"
import {
  initialSuperviseState,
  livenessDecision,
  superviseDecision,
  FAST_CRASH_GIVEUP,
  FAST_CRASH_MS,
  LIVENESS_FAILURE_LIMIT,
  SLOW_CRASH_GIVEUP,
  type StopReason,
  type SuperviseStatus,
} from "@novaclaw/script/supervise"
import { mainRuntimeDirectory } from "./runtime-path"

export type HealthCheck = { wait: Promise<void> }

type SidecarMessage =
  | { type: "ready"; timings?: { sinceProcessStart: number; import: number; listen: number } }
  | { type: "stopped" }
  | { type: "error"; error: { name?: string; message: string; stack?: string } }

export type SidecarListener = { stop: () => Promise<void> }

export type ServerRuntimeOptions = {
  readonly username?: string
  readonly cors?: readonly string[]
  readonly mdns?: boolean
  readonly mdnsDomain?: string
}

const SIDECAR_SERVICE_NAME = "novaclaw server"
const SIDECAR_START_STALL_TIMEOUT = 60_000
const SIDECAR_STOP_TIMEOUT = 2_000
const SIDECAR_LIVENESS_INTERVAL = 2_000
const SIDECAR_HEALTH_INTERVAL = 100
const SIDECAR_HEALTH_TIMEOUT = 60_000
const SIDECAR_HEALTH_CEILING = 30 * 60_000

type SpawnLocalServerOptions = {
  signal?: AbortSignal
  onStdout?: (message: string) => void
  onStderr?: (message: string) => void
  onExit?: (code: number) => void
}

type SuperviseLocalServerOptions = SpawnLocalServerOptions & {
  onState?: (state: SuperviseStatus) => void
}

export function preferAppEnv() {
  const shell = process.platform === "win32" ? null : getUserShell()

  const env: Record<string, string> = {
    ...(shell ? loadShellEnv(shell, getLogger()) : null),
    NOVACLAW_EXPERIMENTAL_ICON_DISCOVERY: "true",
    NOVACLAW_EXPERIMENTAL_FILEWATCHER: "true",
    NOVACLAW_CLIENT: "desktop",
  }
  Object.assign(process.env, env)
}

export async function spawnLocalServer(
  hostname: string,
  port: number,
  password: string | undefined,
  options: SpawnLocalServerOptions,
  runtime: ServerRuntimeOptions = {},
) {
  options.signal?.throwIfAborted()
  const moduleDirectory = dirname(fileURLToPath(import.meta.url))
  const mainDirectory = mainRuntimeDirectory({
    packaged: app.isPackaged,
    appPath: app.isPackaged ? app.getAppPath() : "",
    moduleDirectory,
  })
  const sidecar = join(mainDirectory, "sidecar.js")
  const child = utilityProcess.fork(sidecar, [], {
    cwd: process.cwd(),
    env: createLocalServerEnvironment(),
    serviceName: SIDECAR_SERVICE_NAME,
    stdio: "pipe",
    execArgv: ["--experimental-sqlite"],
  })
  let exited = false
  const exit = defer<number>()

  const onProcessGone = (_event: unknown, details: Details) => {
    if (details.type !== "Utility" || details.name !== SIDECAR_SERVICE_NAME) return
    options.onStderr?.(`utility process gone reason=${details.reason} exitCode=${details.exitCode}`)
  }

  app.on("child-process-gone", onProcessGone)
  child.once("exit", (code) => {
    exited = true
    app.off("child-process-gone", onProcessGone)
    options.onExit?.(code)
    exit.resolve(code)
  })
  child.on("error", (error) => options.onStderr?.(`utility process error: ${serializeError(error).message}`))

  let progressedAt: number | undefined
  let onProgress: (() => void) | undefined
  const noticeProgress = (message: string) => {
    if (!StartupProgress.isBeat(message)) return
    progressedAt = Date.now()
    onProgress?.()
  }
  child.stdout?.on("data", (chunk: Buffer) => {
    const message = chunk.toString("utf8").trimEnd()
    noticeProgress(message)
    options.onStdout?.(message)
  })
  child.stderr?.on("data", (chunk: Buffer) => {
    const message = chunk.toString("utf8").trimEnd()
    noticeProgress(message)
    options.onStderr?.(message)
  })

  await new Promise<void>((resolve, reject) => {
    let done = false
    let timeout: NodeJS.Timeout

    const fail = (error: Error) => {
      if (done) return
      done = true
      cleanup()
      reject(error)
    }

    const refreshTimeout = () => {
      clearTimeout(timeout)
      timeout = setTimeout(() => {
        fail(new Error(`Sidecar did not become ready within ${SIDECAR_START_STALL_TIMEOUT}ms: ${sidecar}`))
      }, SIDECAR_START_STALL_TIMEOUT)
    }

    const onMessage = (message: SidecarMessage) => {
      if (message.type === "ready") {
        if (done) return
        done = true
        cleanup()
        if (message.timings)
          options.onStdout?.(
            `sidecar ready sinceProcessStart=${message.timings.sinceProcessStart}ms ` +
              `import=${message.timings.import}ms listen=${message.timings.listen}ms`,
          )
        resolve()
        return
      }
      if (message.type === "error") {
        fail(
          Object.assign(new Error(message.error.message), {
            stack: message.error.stack,
            ...(message.error.name === undefined ? {} : { name: message.error.name }),
          }),
        )
      }
    }
    const onExit = (code: number) => {
      fail(new Error(`Sidecar exited before ready with code ${code}`))
    }
    const onAbort = () => fail(options.signal?.reason ?? new Error("Sidecar startup cancelled"))
    const cleanup = () => {
      onProgress = undefined
      clearTimeout(timeout)
      child.off("message", onMessage)
      child.off("exit", onExit)
      options.signal?.removeEventListener("abort", onAbort)
    }

    child.on("message", onMessage)
    child.on("exit", onExit)
    options.signal?.addEventListener("abort", onAbort, { once: true })
    if (options.signal?.aborted) return onAbort()
    onProgress = refreshTimeout
    refreshTimeout()
    child.postMessage({
      type: "start",
      hostname,
      port,
      username: runtime.username ?? "novaclaw",
      password,
      cors: [...(runtime.cors ?? [])],
      mdns: runtime.mdns ?? false,
      mdnsDomain: runtime.mdnsDomain ?? "novaclaw.local",
    })
  }).catch(async (error) => {
    if (!exited) child.kill()
    await exit.promise
    throw error
  })

  let pollAbandoned = false
  const abandonPoll = () => {
    pollAbandoned = true
  }

  const wait = (async () => {
    const url = `http://${hostname}:${port}`
    let healthy = false
    const gone = exit.promise.then((code) => {
      if (healthy) return
      throw new Error(`Sidecar exited before health check passed with code ${code}`)
    })

    const ready = pollUntilHealthy({
      probe: async () => {
        const answer = await probeHealth(url, password)
        if (answer === "starting") progressedAt = Date.now()
        if (answer === "healthy") healthy = true
        return answer === "healthy"
      },
      cancelled: () => exited || pollAbandoned,
      intervalMs: SIDECAR_HEALTH_INTERVAL,
      timeoutMs: SIDECAR_HEALTH_TIMEOUT,
      ceilingMs: SIDECAR_HEALTH_CEILING,
      progressedAt: () => progressedAt,
    }).then(() => undefined)

    await Promise.race([ready, gone])
  })()

  let stopping: Promise<void> | undefined

  const stopSidecarTree = () => {
    if (exited) return
    if (child.pid === undefined) {
      child.kill()
      return
    }
    killTreeSync(child.pid, { exited: () => exited })
  }

  return {
    listener: {
      stop: () => {
        abandonPoll()
        if (stopping) return stopping
        if (exited) return Promise.resolve()
        const timer = setTimeout(() => {
          stopSidecarTree()
        }, SIDECAR_STOP_TIMEOUT)
        stopping = exit.promise.then(() => undefined).finally(() => clearTimeout(timer))
        child.postMessage({ type: "stop" })
        return stopping
      },
      terminate: () => {
        abandonPoll()
        stopSidecarTree()
      },
    },
    health: { wait },
  }
}

export async function superviseLocalServer(
  hostname: string,
  port: number,
  password: string | undefined,
  options: SuperviseLocalServerOptions,
  runtime: ServerRuntimeOptions = {},
): Promise<{ listener: SidecarListener; health: HealthCheck }> {
  let stopping = false
  let state = initialSuperviseState
  let startedAt = Date.now()
  let current: Awaited<ReturnType<typeof spawnLocalServer>> | undefined
  let respawnTimer: NodeJS.Timeout | undefined
  let monitorTimer: NodeJS.Timeout | undefined
  let respawning: Promise<void> | undefined
  let monitorEpoch = 0
  let livenessFailures = 0
  let unresponsive = false
  let attempts = 0
  let reason: Exclude<StopReason, "intentional"> = "crash"
  let lastStartFault: string | undefined
  let publication: StartupFaultServer.Publication | undefined
  const note = (message: string) => options.onStderr?.(`[supervise] ${message}`)
  const stopPublication = () => {
    const active = publication
    publication = undefined
    if (active) void active.stop().catch(() => undefined)
  }
  const publishFault = () => {
    const fault = lastStartFault
    if (publication !== undefined || stopping || fault === undefined) return
    void StartupFaultServer.publish({
      hostname,
      port,
      fault: { message: fault },
      onNote: note,
      signal: options.signal,
    })
      .then((published) => {
        if (published === undefined) return
        if (stopping) return void published.stop()
        publication = published
        note(`publishing the startup fault on ${published.url} so a client can read the reason`)
      })
      .catch((error) => note(`could not publish the startup fault: ${String(error)}`))
  }
  const report = (next: SuperviseStatus) => {
    try {
      options.onState?.(next)
    } catch {
      // A reporting surface must never be able to break recovery. Losing one status update is a
      // stale banner; throwing here would abandon the restart itself.
    }
  }

  const stopMonitor = () => {
    monitorEpoch++
    if (monitorTimer) clearTimeout(monitorTimer)
    monitorTimer = undefined
    livenessFailures = 0
  }

  const startMonitor = (handle: Awaited<ReturnType<typeof spawnLocalServer>>) => {
    stopMonitor()
    const epoch = monitorEpoch
    const probe = async () => {
      if (stopping || current !== handle || epoch !== monitorEpoch) return
      const decision = livenessDecision(
        livenessFailures,
        (await probeHealth(`http://${hostname}:${port}`, password)) !== "down",
      )
      if (stopping || current !== handle || epoch !== monitorEpoch) return
      livenessFailures = decision.failures
      if (decision.action === "restart") {
        unresponsive = true
        reason = "unresponsive"
        stopMonitor()
        note(`sidecar missed ${LIVENESS_FAILURE_LIMIT} health checks — terminating the hung process`)
        handle.listener.terminate()
        return
      }
      monitorTimer = setTimeout(() => void probe(), SIDECAR_LIVENESS_INTERVAL)
    }
    void handle.health.wait
      .then(() => {
        if (!stopping && current === handle && epoch === monitorEpoch)
          monitorTimer = setTimeout(() => void probe(), SIDECAR_LIVENESS_INTERVAL)
      })
      .catch(() => undefined)
  }

  const spawnOnce = async () => {
    let readySeen = false
    unresponsive = false
    reason = "crash"
    startedAt = Date.now()
    let handle: Awaited<ReturnType<typeof spawnLocalServer>>
    try {
      handle = await spawnLocalServer(
        hostname,
        port,
        password,
        {
          ...options,
          onExit: (code) => {
            options.onExit?.(code)
            if (readySeen && !stopping) onChildGone(unresponsive || code === 0 ? 1 : code)
          },
        },
        runtime,
      )
    } catch (error) {
      lastStartFault = error instanceof Error ? error.message : String(error)
      throw error
    }
    readySeen = true
    lastStartFault = undefined
    stopPublication()
    return handle
  }

  const onChildGone = (code: number) => {
    stopMonitor()
    const decision = superviseDecision(state, { code, aliveMs: Date.now() - startedAt })
    if (decision.action === "stop-clean") {
      note("sidecar exited cleanly — not restarting")
      report({ phase: "stopped" })
      return
    }
    if (decision.action === "giveup") {
      note(
        `crash loop: ${FAST_CRASH_GIVEUP} consecutive fast exits, or ${SLOW_CRASH_GIVEUP} that lived past ${FAST_CRASH_MS / 1000}s - giving up; the connection banner will show the outage`,
      )
      report({ phase: "gave-up", reason, attempts })
      publishFault()
      return
    }
    attempts++
    note(`sidecar exited (code ${code}) — restarting in ${decision.delayMs / 1000}s`)
    report({ phase: "restarting", reason, attempt: attempts, nextAttemptInMs: decision.delayMs })
    state = decision.next
    respawnTimer = setTimeout(() => {
      respawning = respawn()
    }, decision.delayMs)
  }

  const respawn = async () => {
    if (stopping) return
    try {
      current = await spawnOnce()
      if (stopping) {
        await current.listener.stop().catch(() => undefined)
        report({ phase: "stopped" })
        return
      }
      note("sidecar respawned")
      void current.health.wait.then(
        () => {
          if (!stopping) report({ phase: "running" })
        },
        () => undefined, // a failed startup health is owned by the exit/respawn path
      )
      startMonitor(current)
      current.health.wait.catch((error: unknown) => note(`respawned sidecar health check failed: ${String(error)}`))
    } catch (error) {
      if (stopping) return
      note(`respawn failed before ready: ${error instanceof Error ? error.message : String(error)}`)
      reason = "start-failed"
      onChildGone(1)
    }
  }

  const FIRST_BOOT_FAST_MS = 10_000
  const firstSpawn = async () => {
    for (;;) {
      const attemptedAt = Date.now()
      try {
        return await spawnOnce()
      } catch (error) {
        const aliveMs = Date.now() - attemptedAt
        if (stopping || aliveMs >= FIRST_BOOT_FAST_MS) throw error
        reason = "start-failed"
        const decision = superviseDecision(state, { code: 1, aliveMs })
        if (decision.action !== "restart") {
          report({ phase: "gave-up", reason, attempts })
          publishFault()
          throw error
        }
        attempts++
        note(`sidecar failed before ready — retrying in ${decision.delayMs / 1000}s`)
        report({ phase: "restarting", reason, attempt: attempts, nextAttemptInMs: decision.delayMs })
        state = decision.next
        await pause(decision.delayMs, undefined, { signal: options.signal })
        if (stopping) throw error
      }
    }
  }
  const stop = () => {
    stopping = true
    stopMonitor()
    stopPublication()
    if (respawnTimer) clearTimeout(respawnTimer)
    options.signal?.removeEventListener("abort", onAbort)
    report({ phase: "stopped" })
    return Promise.allSettled([current?.listener.stop(), respawning]).then(() => undefined)
  }
  const onAbort = () => {
    void stop().catch((error) => note(`sidecar stop failed: ${String(error)}`))
  }
  options.signal?.addEventListener("abort", onAbort, { once: true })
  try {
    options.signal?.throwIfAborted()
    current = await firstSpawn()
    if (stopping || options.signal?.aborted) {
      await current.listener.stop()
      throw options.signal?.reason ?? new Error("Sidecar startup cancelled")
    }
  } catch (error) {
    options.signal?.removeEventListener("abort", onAbort)
    throw error
  }
  startMonitor(current)
  void current.health.wait.then(
    () => {
      if (!stopping) report({ phase: "running" })
    },
    () => undefined, // a failed startup health rejects `healthy` to boot, which reports the fault
  )
  return {
    listener: {
      stop,
    },
    health: current.health,
  }
}

export type HealthAnswer = "healthy" | "starting" | "down"

export async function checkHealth(url: string, password?: string | null): Promise<boolean> {
  return (await probeHealth(url, password)) === "healthy"
}

export async function probeHealth(url: string, password?: string | null): Promise<HealthAnswer> {
  let healthUrl: URL
  try {
    healthUrl = new URL("/global/health", url)
  } catch {
    return "down"
  }

  const headers = new Headers()
  if (password) {
    const auth = Buffer.from(`novaclaw:${password}`).toString("base64")
    headers.set("authorization", `Basic ${auth}`)
  }

  try {
    const res = await fetch(healthUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(3000),
    })
    if (res.headers.get(StartupProgress.HEADER) === "1") return "starting"
    if (res.status === 401 || res.status === 403) return "healthy"
    return res.ok ? "healthy" : "down"
  } catch {
    return "down"
  }
}

export function createLocalServerEnvironment(): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) => (value === undefined ? [] : [[key, String(value)]])),
  )
  delete env.DEBUG
  if (process.platform === "linux") delete env.LD_PRELOAD
  if (!app.isPackaged) env.NOVACLAW_DISABLE_CHANNEL_DB = "1"
  if (process.platform === "win32") {
    const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources")
    env.NOVACLAW_RIPGREP_PATH = join(resources, "third-party", "ripgrep", "rg.exe")
    env.NOVACLAW_W64DEVKIT_PATH = join(resources, "third-party", "w64devkit")
    env.NOVACLAW_PORTABLE_GIT_PATH = join(resources, "third-party", "portable-git")
    env.NOVACLAW_IMAGEMAGICK_PATH = join(resources, "third-party", "imagemagick")
  }
  return env
}

function serializeError(error: unknown) {
  if (error instanceof Error) return { name: error.name, message: error.message, stack: error.stack }
  return { message: String(error) }
}

function defer<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
