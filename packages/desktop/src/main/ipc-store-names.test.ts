import { afterAll, describe, expect, mock, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

const FORK_SLOT = Symbol.for("novaclaw.desktop.test.sidecar-fork")
const forkSlot = globalThis as unknown as Record<symbol, (() => unknown) | undefined>

const userData = mkdtempSync(join(tmpdir(), "novaclaw-store-userdata-"))
const outside = mkdtempSync(join(tmpdir(), "novaclaw-store-outside-"))

type Handler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, Handler>()
let dragWindow: {
  isDestroyed: () => boolean
  isFullScreen: () => boolean
  isMaximized: () => boolean
  getPosition: () => [number, number]
  getSize: () => [number, number]
  unmaximize: () => void
  setPosition: (x: number, y: number) => void
} | null = null
let cursor = { x: 100, y: 100 }

const unusable =
  (what: string) =>
  (): never => {
    throw new Error(`${what}() is unreachable from a store-* handler`)
  }

const app = {
  on: () => {},
  off: () => {},
  once: () => {},
  isPackaged: false,
  getVersion: () => "0.0.0-test",
  getPath: (name: string) => {
    if (name !== "userData") throw new Error(`unexpected app.getPath(${name})`)
    return userData
  },
}
const ipcMain = {
  handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
  on: (channel: string, handler: Handler) => handlers.set(channel, handler),
}
const electronStub = {
  app,
  ipcMain,
  ipcRenderer: { invoke: unusable("ipcRenderer.invoke"), send: unusable("ipcRenderer.send") },
  contextBridge: { exposeInMainWorld: unusable("contextBridge.exposeInMainWorld") },
  webUtils: { getPathForFile: unusable("webUtils.getPathForFile") },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => dragWindow },
  screen: { getCursorScreenPoint: () => cursor },
  Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) },
  Notification: class {
    show() {}
  },
  clipboard: { readImage: () => ({ isEmpty: () => true }), readText: () => "", writeText: () => {} },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
  },
  nativeImage: { createEmpty: () => ({}) },
  nativeTheme: { on: () => {}, shouldUseDarkColors: false },
  net: { fetch: unusable("net.fetch") },
  netLog: { startLogging: async () => {}, stopLogging: async () => {} },
  protocol: { handle: () => {}, registerSchemesAsPrivileged: () => {} },
  shell: { openExternal: () => {}, openPath: async () => "" },
  utilityProcess: {
    fork: () => {
      const hook = forkSlot[FORK_SLOT]
      if (!hook) throw new Error("no sidecar fork hook installed for this test")
      return hook()
    },
  },
}
void mock.module("electron", () => ({ default: electronStub, ...electronStub }))
void mock.module("./windows", () => ({
  getPinchZoomEnabled: () => false,
  setPinchZoomEnabled: () => {},
  setTitlebar: () => {},
  updateTitlebar: () => {},
}))

const { registerIpcHandlers } = await import("./ipc")

const unreachable = unusable
registerIpcHandlers({
  killSidecar: unreachable("killSidecar"),
  supervisorState: unreachable("supervisorState"),
  subscribeSupervisorState: unreachable("subscribeSupervisorState"),
  relaunch: unreachable("relaunch"),
  awaitInitialization: unreachable("awaitInitialization"),
  consumeInitialDeepLinks: unreachable("consumeInitialDeepLinks"),
  consumeInitialRecipePackages: unreachable("consumeInitialRecipePackages"),
  getDefaultServerUrl: unreachable("getDefaultServerUrl"),
  setDefaultServerUrl: unreachable("setDefaultServerUrl"),
  getDisplayBackend: unreachable("getDisplayBackend"),
  setDisplayBackend: unreachable("setDisplayBackend"),
  checkAppExists: unreachable("checkAppExists"),
  resolveAppPath: unreachable("resolveAppPath"),
  setBackgroundColor: unreachable("setBackgroundColor"),
  exportDebugLogs: unreachable("exportDebugLogs"),
  recordFatalRendererError: unreachable("recordFatalRendererError"),
  markBootPhase: unreachable("markBootPhase"),
} as unknown as Parameters<typeof registerIpcHandlers>[0])

const invoke = (channel: string, ...args: unknown[]) => {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`no handler registered for "${channel}"`)
  return handler({ sender: { id: 1 } }, ...args)
}

test("Home drag reads the OS cursor and never passes invalid positions to Electron", () => {
  const positions: [number, number][] = []
  dragWindow = {
    isDestroyed: () => false,
    isFullScreen: () => false,
    isMaximized: () => false,
    getPosition: () => [400, 300],
    getSize: () => [800, 600],
    unmaximize: () => {},
    setPosition: (x, y) => positions.push([x, y]),
  }
  try {
    cursor = { x: 100, y: 100 }
    invoke("begin-window-drag", 20, 12)
    cursor = { x: 125, y: 140 }
    invoke("move-window-drag")
    expect(positions).toEqual([[425, 340]])
    cursor = { x: 1e308, y: 140 }
    invoke("move-window-drag")
    expect(positions).toEqual([[425, 340]])
  } finally {
    dragWindow = null
  }
})

const checksum = (content: string) => {
  if (!content) return undefined
  let hash = 0x811c9dc5
  for (let index = 0; index < content.length; index++) {
    hash ^= content.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}
const minted = (kind: "workspace" | "draft", input: string) => {
  const head = (input.slice(0, 12) || kind).replace(/[^a-zA-Z0-9._-]/g, "-")
  return `novaclaw.${kind}.${head}.${checksum(input) ?? "0"}.dat`
}

const LEGITIMATE = [
  "novaclaw.settings",
  "novaclaw.global.dat",
  "default.dat",
  minted("workspace", "C:/Users/nancy/code/llm"),
  minted("workspace", "/home/nancy/code/llm"),
  minted("workspace", ""),
  minted("draft", "01H9XYZABCDEFG"),
  minted("draft", ""),
]

const REFUSED = /Refused store name/
const TRAVERSAL_LEAF = "novaclaw-store-traversal.dat"

afterAll(() => {
  rmSync(userData, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
  rmSync(resolve(userData, "..", TRAVERSAL_LEAF), { force: true })
})

describe("store-* IPC channels only accept known store names", () => {
  test("an invented name is refused by every channel and mints no file", () => {
    const invented = "novaclaw.attacker.dat"
    expect(() => invoke("store-set", invented, "k", "v")).toThrow(REFUSED)
    expect(() => invoke("store-get", invented, "k")).toThrow(REFUSED)
    expect(() => invoke("store-delete", invented, "k")).toThrow(REFUSED)
    expect(() => invoke("store-clear", invented)).toThrow(REFUSED)
    expect(() => invoke("store-keys", invented)).toThrow(REFUSED)
    expect(() => invoke("store-length", invented)).toThrow(REFUSED)
    expect(existsSync(join(userData, invented))).toBe(false)
  })

  test("an ABSOLUTE name is refused — and would otherwise have discarded userData entirely", () => {
    const target = join(outside, "escaped.dat")

    expect(resolve(userData, target)).toBe(target)
    expect(dirname(target)).not.toBe(userData)

    expect(() => invoke("store-set", target, "stolen", "value")).toThrow(REFUSED)
    expect(() => invoke("store-get", target, "stolen")).toThrow(REFUSED)
    expect(existsSync(target)).toBe(false)
  })

  test("a `..` traversal is refused and nothing appears where it pointed", () => {
    const traversal = `../${TRAVERSAL_LEAF}`
    const landing = resolve(userData, traversal)
    expect(dirname(landing)).not.toBe(userData)

    expect(() => invoke("store-set", traversal, "escaped", "value")).toThrow(REFUSED)
    expect(existsSync(landing)).toBe(false)
  })

  test("a non-string name cannot slip past — and no name at all is not the SETTINGS store", () => {
    for (const name of [undefined, null, 42, ["novaclaw.settings"], { toString: () => "default.dat" }]) {
      expect(() => invoke("store-set", name, "smuggled", "value")).toThrow(REFUSED)
    }

    expect(invoke("store-get", "novaclaw.settings", "smuggled")).toBe(null)
  })

  test("every legitimate store still reads, writes, enumerates and clears — inside userData", () => {
    for (const name of LEGITIMATE) {
      invoke("store-clear", name)
      invoke("store-set", name, "language", "nl")
      expect(invoke("store-get", name, "language")).toBe("nl")
      expect(invoke("store-keys", name)).toEqual(["language"])
      expect(invoke("store-length", name)).toBe(1)

      expect(existsSync(join(userData, name))).toBe(true)

      invoke("store-delete", name, "language")
      expect(invoke("store-get", name, "language")).toBe(null)
      invoke("store-clear", name)
      expect(invoke("store-length", name)).toBe(0)
    }
  })
})
