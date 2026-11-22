import { afterEach, describe, expect, mock, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { killTreeSync } from "@novaclaw/core/util/kill-tree"
import { StartupFaultServer } from "@novaclaw/core/startup-fault-server"
import type { DesktopLaunchOptions } from "./desktop-cli"
import type { ServiceInstancePaths } from "./instance-home-path"

void mock.module("electron", () => ({
  default: {},
  app: {
    on: () => {},
    off: () => {},
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getPath: () => tmpdir(),
  },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  utilityProcess: {
    fork: () => {
      throw new Error("the standalone owner must not fork an Electron utility process")
    },
  },
}))
void mock.module("./logging", () => ({
  getLogger: () => ({ log: () => {} }),
  write: () => {},
}))
void mock.module("./store", () => ({
  getStore: () => {
    throw new Error("getStore() is unreachable from the standalone owner")
  },
}))

const { createStandaloneServer, bundledServerBinary, readPublishedFault, timeoutAction, nodeWorkerArgs } = await import(
  "./standalone-server"
)

test("🔴 the bundled server is told to run session workers on this app's Node, from the packaged worker script", () => {
  expect(nodeWorkerArgs("C:/Nova/resources/app.asar", "C:/Nova/NovaClaw.exe")).toEqual([
    "--worker-runtime=C:/Nova/NovaClaw.exe",
    `--worker-entry=${join("C:/Nova/resources/app.asar", "out", "main", "server-runtime", "novaclaw-session-worker.js")}`,
  ])
})

const roots: string[] = []
const spawned: number[] = []

afterEach(() => {
  for (const pid of spawned.splice(0)) if (isAlive(pid)) killTreeSync(pid)
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fakeServerScript(root: string, delay = 0) {
  const script = join(root, "fake-novaclaw.mjs")
  writeFileSync(
    script,
    [
      'import http from "node:http"',
      'const port = Number(process.argv.find((arg) => arg.startsWith("--port=")).slice("--port=".length))',
      "const server = http.createServer((_request, response) => {",
      "  response.statusCode = 200",
      "  response.end(JSON.stringify({ healthy: true }))",
      "})",
      `setTimeout(() => server.listen(port, "127.0.0.1"), ${delay})`,
    ].join("\n"),
  )
  return script
}

function instance(root: string): ServiceInstancePaths {
  return { instanceRoot: root, dataPath: join(root, "data"), homeOverride: undefined }
}

const OPTIONS = {
  hostname: "127.0.0.1",
  username: "novaclaw",
  password: "test-token",
  cors: [],
  mdns: false,
  mdnsDomain: "novaclaw.local",
  supervise: false,
} as DesktopLaunchOptions["server"]

function launchFor(script: string) {
  return {
    command: process.execPath,
    args: (port: number, password: string) => [script, "serve", `--port=${port}`, `--password=${password}`],
  }
}

function descriptor(root: string) {
  return JSON.parse(readFileSync(join(root, "standalone-server.json"), "utf8")) as { pid: number; port: number }
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitGone(pid: number) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (!isAlive(pid)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

describe("standalone server owner", () => {
  test("a missing selected or packaged server cannot select the development runtime", async () => {
    const { app } = await import("electron")
    const saved = process.env.NOVACLAW_SERVER_BINARY
    const packaged = Object.getOwnPropertyDescriptor(app, "isPackaged")!
    const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath")
    try {
      delete process.env.NOVACLAW_SERVER_BINARY
      expect(bundledServerBinary()).toBeUndefined()
      const root = mkdtempSync(join(tmpdir(), "novaclaw-standalone-binary-"))
      roots.push(root)
      process.env.NOVACLAW_SERVER_BINARY = join(root, "novaclaw.exe")
      expect(() => bundledServerBinary()).toThrow(/bundled server is missing or incomplete/)
      writeFileSync(process.env.NOVACLAW_SERVER_BINARY, "fixture")
      expect(bundledServerBinary()).toBe(process.env.NOVACLAW_SERVER_BINARY)
      delete process.env.NOVACLAW_SERVER_BINARY
      Object.defineProperty(app, "isPackaged", { value: true, configurable: true })
      Object.defineProperty(process, "resourcesPath", { value: root, configurable: true })
      expect(() => bundledServerBinary()).toThrow(/bundled server is missing or incomplete/)
    } finally {
      Object.defineProperty(app, "isPackaged", packaged)
      if (resources) Object.defineProperty(process, "resourcesPath", resources)
      else Reflect.deleteProperty(process, "resourcesPath")
      if (saved === undefined) delete process.env.NOVACLAW_SERVER_BINARY
      else process.env.NOVACLAW_SERVER_BINARY = saved
    }
  })

  test("starts the binary, publishes credentials from the live endpoint, and stops the tree", async () => {
    const root = mkdtempSync(join(tmpdir(), "novaclaw-standalone-"))
    roots.push(root)
    const owner = createStandaloneServer(instance(root), OPTIONS, launchFor(fakeServerScript(root)))

    const started = await owner.start(new AbortController().signal)
    await started.healthy
    expect(started.credentials.username).toBe("novaclaw")
    expect(started.credentials.password).toBe("test-token")
    expect(started.credentials.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

    const spawnedPid = descriptor(root).pid
    spawned.push(spawnedPid)
    expect(isAlive(spawnedPid)).toBe(true)

    await owner.stop()
    await waitGone(spawnedPid)
    expect(isAlive(spawnedPid)).toBe(false)
    expect(existsSync(join(root, "standalone-server.json"))).toBe(false)
  })

  test("a retained server survives the client and is reused on the next start", async () => {
    const root = mkdtempSync(join(tmpdir(), "novaclaw-standalone-"))
    roots.push(root)
    const script = fakeServerScript(root)
    const first = createStandaloneServer(instance(root), OPTIONS, launchFor(script))
    const started = await first.start(new AbortController().signal)
    await started.healthy
    const spawnedPid = descriptor(root).pid
    spawned.push(spawnedPid)

    first.retain()
    await first.stop()
    expect(isAlive(spawnedPid)).toBe(true)
    expect(existsSync(join(root, "standalone-server.json"))).toBe(true)

    const second = createStandaloneServer(instance(root), OPTIONS, launchFor(script))
    const reused = await second.start(new AbortController().signal)
    await reused.healthy
    expect(reused.credentials.url).toBe(started.credentials.url)

    await second.stop()
    await waitGone(spawnedPid)
    expect(isAlive(spawnedPid)).toBe(false)
  })

  test("a standalone server that fails to boot publishes its own reason on the instance port", async () => {
    const root = mkdtempSync(join(tmpdir(), "novaclaw-standalone-fault-"))
    roots.push(root)
    const script = join(root, "failing-novaclaw.mjs")
    writeFileSync(
      script,
      [
        'process.stderr.write("[supervise] server exited (code 1) - restarting in 1s\\n")',
        'process.stderr.write("\\u001b[91m\\u001b[1mError: \\u001b[0mConfiguration is invalid at sqlite-stores\\n")',
        'process.stderr.write("? Unrecognized key: disabled_providers\\n")',
        'process.stderr.write("[supervise] crash loop - supervision gave up\\n")',
        "process.exit(1)",
      ].join("\n"),
    )
    const owner = createStandaloneServer(instance(root), OPTIONS, launchFor(script))
    const started = owner.start(new AbortController().signal)
    const health = started.then((value) => value.healthy.catch(() => undefined))

    let fault: { message: string; detail?: string } | undefined
    const url = started.then((value) => value.credentials.url)
    try {
      for (let attempt = 0; attempt < 100 && fault === undefined; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        const response = await fetch(`${await url}/global/health`).catch(() => undefined)
        if (!response) continue
        expect(response.status).toBe(503)
        expect(response.headers.get("x-novaclaw-fault")).toBe("1")
        fault = (await response.json()).fault
      }
      expect(fault).toEqual({
        message: "Error: Configuration is invalid at sqlite-stores",
        detail: "? Unrecognized key: disabled_providers",
      })
    } finally {
      await owner.stop()
      await health.catch(() => undefined)
    }
    expect(await fetch(`${await url}/global/health`).catch(() => undefined)).toBeUndefined()
  }, 30_000)

  test("the health timeout keeps a publisher and kills anything else", () => {
    expect(timeoutAction(undefined)).toEqual({ kind: "kill-child" })
    const fault = { message: "Error: Configuration is invalid at sqlite-stores" }
    expect(timeoutAction(fault)).toEqual({ kind: "keep-publisher", fault })
  })

  test("the fault reader believes only the instance's own marker", async () => {
    const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") })
    const port = Number(probe.port)
    probe.stop(true)

    const publication = await StartupFaultServer.publish({
      hostname: "127.0.0.1",
      port,
      fault: { message: "Error: Configuration is invalid", detail: "? Unrecognized key: x" },
    })
    expect(publication).toBeDefined()
    try {
      expect(await readPublishedFault(`http://127.0.0.1:${port}`, "test-token")).toEqual({
        message: "Error: Configuration is invalid",
        detail: "? Unrecognized key: x",
      })
    } finally {
      await publication?.stop()
    }

    const bare = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(JSON.stringify({ degraded: true, fault: { message: "planted" } }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
    })
    try {
      expect(await readPublishedFault(`http://127.0.0.1:${Number(bare.port)}`, "test-token")).toBeUndefined()
    } finally {
      bare.stop(true)
    }
  })

  test("publishes credentials while the server is still starting", async () => {
    const root = mkdtempSync(join(tmpdir(), "novaclaw-standalone-"))
    roots.push(root)
    const owner = createStandaloneServer(instance(root), OPTIONS, launchFor(fakeServerScript(root, 1500)))
    const started = await owner.start(new AbortController().signal)
    spawned.push(descriptor(root).pid)
    let healthy = false
    const ready = started.healthy.then(() => {
      healthy = true
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(healthy).toBe(false)
      await ready
      expect(healthy).toBe(true)
    } finally {
      await owner.stop()
    }
  })
})
