import * as http from "node:http"
import * as tls from "node:tls"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { enableCompileCache } from "./compile-cache"

type NodeHttpWithEnvProxy = typeof http & {
  setGlobalProxyFromEnv: () => void
}

type NodeTlsWithSystemCertificates = typeof tls & {
  getCACertificates: (type: "default" | "system") => string[]
  setDefaultCACertificates: (certificates: string[]) => void
}

type StartCommand = {
  type: "start"
  hostname: string
  port: number
  username: string
  password?: string
  cors: string[]
  mdns: boolean
  mdnsDomain: string
}

type StopCommand = { type: "stop" }
type SidecarCommand = StartCommand | StopCommand

type SidecarMessage =
  | {
      type: "ready"
      timings: { sinceProcessStart: number; import: number; listen: number }
    }
  | { type: "stopped" }
  | { type: "error"; error: { name?: string; message: string; stack?: string } }

type ParentPort = {
  postMessage(message: SidecarMessage): void
  on(event: "message", listener: (event: { data: unknown }) => void): void
}

type Listener = {
  stop(close?: boolean): void | Promise<void>
}

type ServerModule = {
  configureServerLaunchCredential(input: { readonly password?: string; readonly username?: string }): void
  killOwnedProcesses(): Promise<void>
  Server: {
    listen(options: {
      port: number
      hostname: string
      username: string
      password: string
      cors: string[]
      mdns?: boolean
      mdnsDomain?: string
    }): Promise<Listener>
  }
}

const parentPort = getParentPort()
let listener: Listener | undefined
let killOwnedProcesses: (() => Promise<void>) | undefined

parentPort.on("message", (event) => {
  const command = parseCommand(event.data)
  if (!command) return
  if (command.type === "stop") {
    void stop()
    return
  }
  void start(command)
})

async function start(command: StartCommand) {
  try {
    ensureLoopbackNoProxy()
    useSystemCertificates()
    useEnvProxy()
    const cache = enableCompileCache()
    if (!cache.enabled) console.warn(`[novaclaw] compile cache off (${cache.reason}) — startup will be slower`)
    const serverURL = pathToFileURL(
      join(dirname(fileURLToPath(import.meta.url)), "server-runtime", "novaclaw-server.js"),
    ).href
    const beforeImport = performance.now()
    const { Server, configureServerLaunchCredential, killOwnedProcesses: sweep } = (await import(
      /* @vite-ignore */ serverURL
    )) as ServerModule
    configureServerLaunchCredential({ password: command.password, username: command.username })
    killOwnedProcesses = sweep

    const beforeListen = performance.now()
    listener = await Server.listen({
      port: command.port,
      hostname: command.hostname,
      username: command.username,
      password: command.password ?? "",
      cors: ["nc://renderer", ...command.cors],
      mdns: command.mdns,
      mdnsDomain: command.mdnsDomain,
    })
    const done = performance.now()
    parentPort.postMessage({
      type: "ready",
      timings: {
        sinceProcessStart: Math.round(done),
        import: Math.round(beforeListen - beforeImport),
        listen: Math.round(done - beforeListen),
      },
    })
  } catch (error) {
    console.error("[novaclaw] sidecar failed to start:", error)
    parentPort.postMessage({ type: "error", error: serializeError(error) })
    setImmediate(() => process.exit(1))
  }
}

async function stop() {
  try {
    await killOwnedProcesses?.().catch((error) => console.error("[novaclaw] owned process sweep failed:", error))
    await listener?.stop()
  } finally {
    listener = undefined
    parentPort.postMessage({ type: "stopped" })
    setImmediate(() => process.exit(0))
  }
}

function ensureLoopbackNoProxy() {
  const loopback = ["127.0.0.1", "localhost", "::1"]
  const upsert = (key: string) => {
    const items = (process.env[key] ?? "")
      .split(",")
      .map((value: string) => value.trim())
      .filter((value: string) => Boolean(value))

    for (const host of loopback) {
      if (items.some((value: string) => value.toLowerCase() === host)) continue
      items.push(host)
    }

    process.env[key] = items.join(",")
  }

  upsert("NO_PROXY")
  upsert("no_proxy")
}

function useSystemCertificates() {
  try {
    const nodeTls = tls as NodeTlsWithSystemCertificates
    nodeTls.setDefaultCACertificates([
      ...new Set([...nodeTls.getCACertificates("default"), ...nodeTls.getCACertificates("system")]),
    ])
  } catch (error) {
    console.warn("failed to load system certificates", error)
  }
}

function useEnvProxy() {
  try {
    ;(http as NodeHttpWithEnvProxy).setGlobalProxyFromEnv()
  } catch (error) {
    console.warn("failed to load proxy environment", error)
  }
}

function parseCommand(value: unknown): SidecarCommand | undefined {
  if (!value || typeof value !== "object") return
  const command = value as Partial<StartCommand | StopCommand>
  if (command.type === "stop") return { type: "stop" }
  if (command.type !== "start") return
  if (typeof command.hostname !== "string") return
  if (typeof command.port !== "number") return
  if (typeof command.username !== "string") return
  if (command.password !== undefined && typeof command.password !== "string") return
  if (!Array.isArray(command.cors) || command.cors.some((origin) => typeof origin !== "string")) return
  if (typeof command.mdns !== "boolean") return
  if (typeof command.mdnsDomain !== "string") return
  return {
    type: "start",
    hostname: command.hostname,
    port: command.port,
    username: command.username,
    password: command.password,
    cors: command.cors,
    mdns: command.mdns,
    mdnsDomain: command.mdnsDomain,
  }
}

function serializeError(error: unknown) {
  if (error instanceof Error) return { name: error.name, message: error.message, stack: error.stack }
  return { message: String(error) }
}

function getParentPort() {
  const port = process.parentPort as ParentPort | undefined
  if (!port) throw new Error("Sidecar parent port unavailable")
  return port
}
