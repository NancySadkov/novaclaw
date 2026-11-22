import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { statSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { app } from "electron"
import { ServerToken } from "@novaclaw/core/server-token"
import { killTreeSync } from "@novaclaw/core/util/kill-tree"
import { ProcessClaim } from "@novaclaw/core/util/process-claim"
import type { SuperviseStatus } from "@novaclaw/script/supervise"
import type { ServerReadyData } from "../preload/types"
import type { DesktopLaunchOptions } from "./desktop-cli"
import { pollUntilHealthy } from "./health-poll"
import { serviceHomeArgs, type ServiceInstancePaths } from "./instance-home-path"
import { probeLocalPort } from "./local-instance"
import type { LocalInstanceOwner } from "./lifecycle"
import { write as writeLog } from "./logging"
import { checkHealth, createLocalServerEnvironment, probeHealth } from "./server"
import { StartupFaultServer } from "@novaclaw/core/startup-fault-server"
import { StartupFault } from "@novaclaw/schema/startup-fault"
import { StartupProgress } from "@novaclaw/core/startup-progress"

const START_TIMEOUT_MS = 60_000
const START_CEILING_MS = 30 * 60_000
const STOP_TIMEOUT_MS = 8_000
const HEALTH_INTERVAL_MS = 100
const FAULT_PROBE_MS = 3_000

export function bundledServerBinary(): string | undefined {
  const override = process.env.NOVACLAW_SERVER_BINARY
  if (!override && !app.isPackaged) return undefined
  const binary = override ?? join(process.resourcesPath, "server", serverExecutableName())
  if (!statSync(binary, { throwIfNoEntry: false })?.isFile())
    throw new Error(`NovaClaw's bundled server is missing or incomplete: ${binary}. Restore the NovaClaw distribution.`)
  return binary
}

export function nodeWorkerArgs(
  appPath: string = app.getAppPath(),
  runtime: string = process.execPath,
): string[] {
  return [
    `--worker-runtime=${runtime}`,
    `--worker-entry=${join(appPath, "out", "main", "server-runtime", "novaclaw-session-worker.js")}`,
  ]
}

function serverExecutableName() {
  return process.platform === "win32" ? "novaclaw.exe" : "novaclaw"
}

type StandaloneDescriptor = {
  readonly id: string
  readonly port: number
  readonly hostname: string
  readonly username: string
  readonly password: string
  readonly pid: number
  readonly startedAt: number
}

function descriptorPath(instanceRoot: string) {
  return join(instanceRoot, "standalone-server.json")
}

function readDescriptor(instanceRoot: string): StandaloneDescriptor | undefined {
  try {
    const parsed = JSON.parse(readFileSync(descriptorPath(instanceRoot), "utf8")) as Partial<StandaloneDescriptor>
    if (
      typeof parsed.id === "string" &&
      Number.isInteger(parsed.port) &&
      parsed.port! > 0 &&
      typeof parsed.hostname === "string" &&
      typeof parsed.username === "string" &&
      typeof parsed.password === "string" &&
      Number.isInteger(parsed.pid) &&
      parsed.pid! > 0 &&
      typeof parsed.startedAt === "number" &&
      Number.isFinite(parsed.startedAt)
    )
      return parsed as StandaloneDescriptor
  } catch {}
  return undefined
}

function writeDescriptor(instanceRoot: string, descriptor: StandaloneDescriptor) {
  const target = descriptorPath(instanceRoot)
  writeFileSync(`${target}.tmp`, JSON.stringify(descriptor))
  renameSync(`${target}.tmp`, target)
}

function clearDescriptor(instanceRoot: string, id: string) {
  if (readDescriptor(instanceRoot)?.id !== id) return
  try {
    rmSync(descriptorPath(instanceRoot), { force: true })
  } catch {}
}

function loopbackUrl(hostname: string, port: number) {
  const host = hostname === "0.0.0.0" || hostname === "::" || hostname === "[::]" ? "127.0.0.1" : hostname
  const shown = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host
  return `http://${shown}:${port}`
}

export async function readPublishedFault(url: string, password: string): Promise<StartupFault.Fault | undefined> {
  try {
    const headers = new Headers()
    headers.set("authorization", `Basic ${Buffer.from(`novaclaw:${password}`).toString("base64")}`)
    const response = await fetch(`${url}/global/health`, {
      headers,
      signal: AbortSignal.timeout(FAULT_PROBE_MS),
    })
    if (response.headers.get(StartupFault.HEADER) !== "1") return undefined
    return StartupFault.read(await response.json())
  } catch {
    return undefined
  }
}

export type TimeoutAction =
  | { readonly kind: "keep-publisher"; readonly fault: StartupFault.Fault }
  | { readonly kind: "kill-child" }

export const timeoutAction = (published: StartupFault.Fault | undefined): TimeoutAction =>
  published === undefined ? { kind: "kill-child" } : { kind: "keep-publisher", fault: published }

async function disposeRemote(url: string, password: string): Promise<boolean> {
  try {
    const headers = new Headers()
    headers.set("authorization", `Basic ${Buffer.from(`novaclaw:${password}`).toString("base64")}`)
    const response = await fetch(`${url}/global/dispose`, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(STOP_TIMEOUT_MS),
    })
    return response.ok
  } catch {
    return false
  }
}

export type StandaloneLaunch = {
  readonly command: string
  readonly args: (port: number, password: string) => string[]
}

export function createStandaloneServer(
  instance: ServiceInstancePaths,
  options: DesktopLaunchOptions["server"],
  launch?: StandaloneLaunch,
): LocalInstanceOwner & {
  state(): SuperviseStatus
  subscribe(listener: (state: SuperviseStatus) => void): () => void
  retain(): void
} {
  const databaseFile = join(instance.dataPath, "novaclaw.db")
  const listeners = new Set<(state: SuperviseStatus) => void>()
  let status: SuperviseStatus = { phase: "starting" }
  let retained = false
  let stopped = false
  let child: ChildProcess | undefined
  const faultTail = StartupFaultServer.tail()
  let publication: StartupFaultServer.Publication | undefined
  const stopPublication = () => {
    const active = publication
    publication = undefined
    if (active) void active.stop().catch(() => undefined)
  }
  const publishFault = (port: number) => {
    const fault = faultTail.fault()
    if (publication !== undefined || stopped || fault === undefined) return
    void StartupFaultServer
      .publish({ hostname: options.hostname, port, fault, onNote: (message) => writeLog("server", message, {}, "warn") })
      .then((published) => {
        if (published === undefined) return
        if (stopped) return void published.stop()
        publication = published
        writeLog("server", "publishing the startup fault", { url: published.url, message: fault.message })
      })
      .catch((error) => writeLog("server", "could not publish the startup fault", { error: String(error) }, "warn"))
  }

  const report = (next: SuperviseStatus) => {
    status = next
    for (const listener of listeners) {
      try {
        listener(next)
      } catch {}
    }
  }

  const serveArgs = (port: number, password: string) => [
    "serve",
    `--port=${port}`,
    `--hostname=${options.hostname}`,
    `--username=${options.username}`,
    `--password=${password}`,
    ...(options.maxUptime ? [`--max-uptime=${options.maxUptime}`] : []),
    ...(options.mdns ? ["--mdns", `--mdns-domain=${options.mdnsDomain}`] : []),
    ...serviceHomeArgs(instance),
    ...nodeWorkerArgs(),
  ]

  const command = launch?.command ?? bundledServerBinary()
  if (!command) throw new Error("the standalone NovaClaw server binary is not present in this build")
  const argsFor = launch?.args ?? serveArgs

  let progressedAt: number | undefined
  const noticeProgress = (message: string) => {
    if (StartupProgress.isBeat(message)) progressedAt = Date.now()
  }
  const waitHealthy = (url: string, password: string, cancelled: () => boolean) =>
    pollUntilHealthy({
      probe: async () => {
        const answer = await probeHealth(url, password)
        if (answer === "starting") progressedAt = Date.now()
        return answer === "healthy"
      },
      cancelled,
      intervalMs: HEALTH_INTERVAL_MS,
      timeoutMs: START_TIMEOUT_MS,
      ceilingMs: START_CEILING_MS,
      progressedAt: () => progressedAt,
    })

  return {
    state: () => status,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    retain: () => {
      retained = true
    },
    async start(signal) {
      signal.throwIfAborted()
      stopPublication()
      const existing = readDescriptor(instance.instanceRoot)
      if (existing && existing.hostname === options.hostname && ProcessClaim.held(existing)) {
        const url = loopbackUrl(existing.hostname, existing.port)
        if (await checkHealth(url, existing.password)) {
          writeLog("server", "reusing the running NovaClaw server", { url })
          report({ phase: "running" })
          return {
            credentials: { url, username: existing.username, password: existing.password },
            healthy: Promise.resolve(),
          }
        }
        clearDescriptor(instance.instanceRoot, existing.id)
      }

      const port = options.port && options.port > 0 ? options.port : await probeLocalPort(signal)
      const password = ServerToken.storedPassword(databaseFile) ?? options.password ?? randomUUID()
      signal.throwIfAborted()
      const started = spawn(command, argsFor(port, password), {
        cwd: process.cwd(),
        detached: true,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: createLocalServerEnvironment(),
      })
      child = started
      const url = loopbackUrl(options.hostname, port)
      const id = randomUUID()
      progressedAt = undefined
      started.stdout?.on("data", (chunk: Buffer) => {
        const message = chunk.toString("utf8").trimEnd()
        noticeProgress(message)
        writeLog("server", "stdout", { message })
      })
      started.stderr?.on("data", (chunk: Buffer) => {
        const message = chunk.toString("utf8").trimEnd()
        noticeProgress(message)
        writeLog("server", "stderr", { message }, "warn")
        faultTail.push(message)
      })
      started.once("exit", (code) => {
        if (stopped || child !== started) return
        writeLog("server", "standalone server exited", { code }, code === 0 ? "info" : "warn")
        publishFault(port)
        report({ phase: "gave-up", reason: "crash", attempts: 1 })
      })
      if (started.pid === undefined) {
        started.kill()
        throw new Error("the standalone NovaClaw server did not start")
      }
      writeDescriptor(instance.instanceRoot, {
        id,
        port,
        hostname: options.hostname,
        username: options.username,
        password,
        pid: started.pid,
        startedAt: Date.now(),
      })

      const healthy = waitHealthy(url, password, () => signal.aborted || stopped || child !== started)
        .then((result) => {
          if (result === "cancelled") throw signal.reason ?? new Error("the standalone server start was cancelled")
          writeLog("server", "standalone server ready", { url })
          report({ phase: "running" })
        })
        .catch(async (error) => {
          const action = timeoutAction(await readPublishedFault(url, password))
          if (action.kind === "keep-publisher") {
            writeLog("server", "standalone server published a startup fault", {
              url,
              message: action.fault.message,
            })
            report({ phase: "gave-up", reason: "start-failed", attempts: 1 })
            clearDescriptor(instance.instanceRoot, id)
            throw new Error(StartupFault.describe(action.fault))
          }
          await stopChild(started)
          clearDescriptor(instance.instanceRoot, id)
          throw error
        })
      return { credentials: { url, username: options.username, password }, healthy }
    },
    async stop() {
      if (stopped) return
      stopped = true
      stopPublication()
      report({ phase: "stopped" })
      const current = child
      child = undefined
      if (retained) return
      const descriptor = readDescriptor(instance.instanceRoot)
      if (descriptor) {
        await disposeRemote(loopbackUrl(descriptor.hostname, descriptor.port), descriptor.password)
      }
      if (current) await stopChild(current)
      else if (descriptor && ProcessClaim.held(descriptor)) killTreeSync(descriptor.pid)
      if (descriptor) clearDescriptor(instance.instanceRoot, descriptor.id)
    },
  }

  async function stopChild(current: ChildProcess) {
    if (current.exitCode !== null || current.pid === undefined) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STOP_TIMEOUT_MS)
      current.once("exit", () => {
        clearTimeout(timer)
        resolve()
      })
      killTreeSync(current.pid)
    })
  }
}
