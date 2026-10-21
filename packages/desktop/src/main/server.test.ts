import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import path from "node:path"


const realShellEnv = { ...(await import("./shell-env")) }

const FORK_SLOT = Symbol.for("novaclaw.desktop.test.sidecar-fork")
const forkSlot = globalThis as unknown as Record<symbol, (() => unknown) | undefined>
void mock.module("electron", () => ({
  default: {},
  app: { on: () => {}, off: () => {}, isPackaged: false, getAppPath: () => "/development/desktop" },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  utilityProcess: {
    fork: () => {
      const hook = forkSlot[FORK_SLOT]
      if (!hook) throw new Error("no sidecar fork hook installed for this test")
      return hook()
    },
  },
}))
void mock.module("./logging", () => ({
  getLogger: () => ({ log: () => {} }),
  write: () => {},
}))
void mock.module("./store", () => ({
  getStore: () => {
    throw new Error("getStore() is unreachable from preferAppEnv")
  },
}))
void mock.module("./shell-env", () => ({
  ...realShellEnv,
  getUserShell: () => "/bin/sh",
  loadShellEnv: () => null,
}))

const { preferAppEnv, createLocalServerEnvironment } = await import("./server")

test("development Windows servers use the prepared bundled tools", () => {
  if (process.platform !== "win32") return
  const env = createLocalServerEnvironment()
  const root = path.join("/development/desktop", "resources", "third-party")
  expect(env.NOVACLAW_PORTABLE_GIT_PATH).toBe(path.join(root, "portable-git"))
  expect(env.NOVACLAW_W64DEVKIT_PATH).toBe(path.join(root, "w64devkit"))
  expect(env.NOVACLAW_RIPGREP_PATH).toBe(path.join(root, "ripgrep", "rg.exe"))
  expect(env.NOVACLAW_IMAGEMAGICK_PATH).toBe(path.join(root, "imagemagick"))
})

const XDG_HOMES = ["XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"] as const
const MANAGED_KEYS = [
  "NOVACLAW_DEV_ISOLATED",
  "NOVACLAW_CLIENT",
  "NOVACLAW_EXPERIMENTAL_ICON_DISCOVERY",
  "NOVACLAW_EXPERIMENTAL_FILEWATCHER",
  ...XDG_HOMES,
] as const

const clearManaged = () => {
  for (const key of MANAGED_KEYS) delete process.env[key]
}

describe("preferAppEnv", () => {
  let saved: ReadonlyArray<readonly [string, string | undefined]> = []

  beforeEach(() => {
    saved = MANAGED_KEYS.map((key) => [key, process.env[key]] as const)
    clearManaged()
  })

  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  test("leaves the XDG homes unset outside dev-isolated mode (the v0.1.0 regression)", () => {
    preferAppEnv()

    expect(XDG_HOMES.filter((key) => process.env[key] === "undefined")).toEqual([])
    expect(XDG_HOMES.filter((key) => key in process.env)).toEqual([])
  })

  test("dev isolation does not manufacture four alternate instance roots", () => {
    process.env.NOVACLAW_DEV_ISOLATED = "1"

    preferAppEnv()

    expect(XDG_HOMES.filter((key) => key in process.env)).toEqual([])
  })

  test("never overwrites an XDG home the environment already provides", () => {
    process.env.XDG_CONFIG_HOME = "/existing/config"

    preferAppEnv()

    expect(process.env.XDG_CONFIG_HOME).toBe("/existing/config")
    expect(["XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"].filter((key) => key in process.env)).toEqual([])
  })

  test("dev isolation leaves an inherited XDG value untouched without filling its siblings", () => {
    process.env.NOVACLAW_DEV_ISOLATED = "1"
    process.env.XDG_DATA_HOME = "/existing/data"

    preferAppEnv()

    expect(process.env.XDG_DATA_HOME).toBe("/existing/data")
    expect(["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"].filter((key) => key in process.env)).toEqual([])
  })

  test("keeps default state and data paths consistent between desktop and CLI", () => {
    preferAppEnv()

    expect("XDG_STATE_HOME" in process.env).toBe(false)

    clearManaged()
    process.env.XDG_STATE_HOME = "/existing/state"
    preferAppEnv()
    expect(process.env.XDG_STATE_HOME).toBe("/existing/state")
  })

  test("stamps the desktop client marker and the experimental flags", () => {
    preferAppEnv()

    expect({
      client: process.env.NOVACLAW_CLIENT,
      icons: process.env.NOVACLAW_EXPERIMENTAL_ICON_DISCOVERY,
      filewatcher: process.env.NOVACLAW_EXPERIMENTAL_FILEWATCHER,
    }).toEqual({ client: "desktop", icons: "true", filewatcher: "true" })
  })
})
