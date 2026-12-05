export * as BrowserLaunch from "./launch"

import { Directory } from "../util/directory"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Global } from "../global"
import { OwnedProcesses } from "../util/owned-processes"

export interface Browser {
  readonly port: number
  readonly executable: string
  readonly profile: string
  readonly close: () => Promise<void>
}

const PROFILE_DIR = path.join(Global.Path.data, "browser-profile")
const STATE_FILE = path.join(PROFILE_DIR, "novaclaw-browser.json")
const PORT_FILE = path.join(PROFILE_DIR, "DevToolsActivePort")

export const candidates = (platform: NodeJS.Platform = process.platform): ReadonlyArray<string> => {
  if (platform === "win32")
    return [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ]
  if (platform === "darwin")
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ]
  return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"]
}

export const findExecutable = (exists: (file: string) => boolean = existsSync, platform = process.platform): string | undefined =>
  candidates(platform).find((file) => exists(file))

export const address = (port: number): string => `http://127.0.0.1:${port}`

interface State {
  readonly pid: number
  readonly port: number
}

const readState = (): State | undefined => {
  try {
    const value = JSON.parse(readFileSync(STATE_FILE, "utf8")) as State
    return typeof value.port === "number" && value.port > 0 ? value : undefined
  } catch {
    return undefined
  }
}

const listens = async (port: number): Promise<boolean> => {
  try {
    const response = await fetch(`${address(port)}/json/version`, { signal: AbortSignal.timeout(1500) })
    return response.ok
  } catch {
    return false
  }
}

const adopt = (state: State, executable: string): Browser => {
  OwnedProcesses.register(state.pid)
  return {
    port: state.port,
    executable,
    profile: PROFILE_DIR,
    close: async () => {},
  }
}

export const ensure = async (): Promise<Browser> => {
  const executable = findExecutable()
  const previous = readState()
  if (previous && (await listens(previous.port))) return adopt(previous, executable ?? "")

  if (!executable)
    throw new Error(
      "no Chromium-based browser was found, so the browser tool cannot run. Edge, Chrome or Chromium is enough; " +
        "Firefox has no complete automation channel. The computer tool can still read a browser window through accessibility.",
    )

  Directory.ensureSync(PROFILE_DIR)
  rmSync(PORT_FILE, { force: true })
  rmSync(STATE_FILE, { force: true })

  const child = Bun.spawn(
    [
      executable,
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${PROFILE_DIR}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-extensions",
      "--hide-scrollbars",
      "--mute-audio",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "pipe" },
  )
  const release = OwnedProcesses.register(child)

  const started = Date.now()
  while (Date.now() - started < 20_000) {
    if (existsSync(PORT_FILE)) {
      const port = Number.parseInt(readFileSync(PORT_FILE, "utf8").split("\n")[0] ?? "", 10)
      if (Number.isFinite(port) && port > 0 && (await listens(port))) {
        const state: State = { pid: child.pid, port }
        writeFileSync(STATE_FILE, JSON.stringify(state), "utf8")
        return {
          port,
          executable,
          profile: PROFILE_DIR,
          close: async () => {
            release()
            child.kill()
            rmSync(STATE_FILE, { force: true })
          },
        }
      }
    }
    if (child.exitCode !== null) break
    await Bun.sleep(100)
  }

  release()
  child.kill()
  const reported = await new Response(child.stderr).text().catch(() => "")
  throw new Error(
    `the browser did not open an automation channel within 20 s (${executable})` +
      (reported.trim() === "" ? "" : `: ${reported.trim().split("\n").slice(-3).join(" ")}`),
  )
}
