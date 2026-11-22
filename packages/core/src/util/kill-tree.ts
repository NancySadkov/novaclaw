export * as KillTree from "./kill-tree"


import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { readFile, readdir } from "node:fs/promises"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"
import { StallLabel } from "./stall-label"

export const SIGKILL_TIMEOUT_MS = 200

export type KillTreeTarget = ChildProcess | { readonly pid?: number | undefined } | number | undefined | null

export type KillTreeOptions = {
  exited?: () => boolean
}

function killTreePid(target: KillTreeTarget): number | undefined {
  const pid = typeof target === "number" ? target : target?.pid
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return undefined
  return pid
}

function killTreeHandle(target: KillTreeTarget): ChildProcess | undefined {
  if (target === null || target === undefined || typeof target === "number") return undefined
  return typeof (target as ChildProcess).kill === "function" ? (target as ChildProcess) : undefined
}

function taskkill(pid: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const killer = spawn("taskkill", ["/pid", String(pid), "/f", "/t"], {
      stdio: "ignore",
      windowsHide: true,
    })
    killer.once("exit", () => resolve(true))
    killer.once("error", () => resolve(false))
  })
}

function taskkillSync(pid: number): boolean {
  const out = StallLabel.within(`spawnSync taskkill /pid ${pid} /t`, () =>
    spawnSync("taskkill", ["/pid", String(pid), "/f", "/t"], {
      stdio: "ignore",
      windowsHide: true,
    }),
  )
  return out.error === undefined
}

function signalOne(pid: number, signal: NodeJS.Signals, handle?: ChildProcess): boolean {
  try {
    if (handle) return handle.kill(signal)
    process.kill(pid, signal)
    return true
  } catch {
    return false
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}

function ppidFromStat(stat: string): number | undefined {
  const close = stat.lastIndexOf(")")
  if (close < 0) return undefined
  const ppid = Number(
    stat
      .slice(close + 1)
      .trim()
      .split(/\s+/)[1],
  )
  return Number.isInteger(ppid) ? ppid : undefined
}

function parsePs(text: string, into: Map<number, number>): Map<number, number> {
  for (const line of text.split("\n")) {
    const [first, second] = line.trim().split(/\s+/)
    const pid = Number(first)
    const ppid = Number(second)
    if (Number.isInteger(pid) && pid > 0 && Number.isInteger(ppid)) into.set(pid, ppid)
  }
  return into
}

export type ProcessSnapshot = { readonly parents: ReadonlyMap<number, number>; readonly available: boolean }

async function windowsParentMap(): Promise<ProcessSnapshot> {
  return new Promise<ProcessSnapshot>((resolve) => {
    let out = ""
    let settled = false
    const finish = (available: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      const parents = parsePs(out, new Map())
      resolve({ parents, available: available && parents.size > 0 })
    }
    const powershell = spawn(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | ForEach-Object { Write-Output ([string]$_.ProcessId + ' ' + [string]$_.ParentProcessId) }",
      ],
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    )
    powershell.stdout?.on("data", (chunk) => {
      out += String(chunk)
    })
    powershell.once("error", () => finish(false))
    powershell.once("close", (code) => finish(code === 0))
    const timeout = setTimeout(() => {
      powershell.kill()
      finish(false)
    }, 5_000)
    timeout.unref()
  })
}

async function parentSnapshot(): Promise<ProcessSnapshot> {
  if (process.platform === "win32") return windowsParentMap()
  const map = new Map<number, number>()
  if (existsSync("/proc/self/stat")) {
    const entries = await readdir("/proc").catch(() => [] as string[])
    await Promise.all(
      entries.map(async (entry) => {
        const pid = Number(entry)
        if (!Number.isInteger(pid) || pid <= 0) return
        const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "")
        const ppid = ppidFromStat(stat)
        if (ppid !== undefined) map.set(pid, ppid)
      }),
    )
    if (map.size) return { parents: map, available: true }
  }
  const text = await new Promise<string>((resolve) => {
    let out = ""
    const ps = spawn("ps", ["-A", "-o", "pid=,ppid="], { stdio: ["ignore", "pipe", "ignore"] })
    ps.stdout?.on("data", (chunk) => {
      out += String(chunk)
    })
    ps.once("error", () => resolve(""))
    ps.once("close", () => resolve(out))
  })
  parsePs(text, map)
  return { parents: map, available: map.size > 0 }
}

async function parentMap(): Promise<ReadonlyMap<number, number>> {
  return (await parentSnapshot()).parents
}

function parentMapSync(): Map<number, number> {
  const map = new Map<number, number>()
  if (existsSync("/proc/self/stat")) {
    let entries: string[] = []
    try {
      entries = readdirSync("/proc")
    } catch {
      entries = []
    }
    for (const entry of entries) {
      const pid = Number(entry)
      if (!Number.isInteger(pid) || pid <= 0) continue
      let stat = ""
      try {
        stat = readFileSync(`/proc/${pid}/stat`, "utf8")
      } catch {
        continue
      }
      const ppid = ppidFromStat(stat)
      if (ppid !== undefined) map.set(pid, ppid)
    }
    if (map.size) return map
  }
  const out = StallLabel.within("spawnSync ps", () => spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }))
  return parsePs(out.stdout ?? "", map)
}

export function descendantsOf(pid: number, parents: ReadonlyMap<number, number>): number[] {
  const children = new Map<number, number[]>()
  for (const [child, parent] of parents) {
    const list = children.get(parent)
    if (list) list.push(child)
    else children.set(parent, [child])
  }
  const seen = new Set<number>([pid])
  const out: number[] = []
  const walk = (root: number) => {
    for (const child of children.get(root) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      walk(child)
      out.push(child)
    }
  }
  walk(pid)
  return out
}

export async function processSnapshot(): Promise<ProcessSnapshot> {
  return parentSnapshot()
}

export async function descendants(pid: number): Promise<number[] | undefined> {
  if (!Number.isInteger(pid) || pid <= 0) return undefined
  const snapshot = await parentSnapshot()
  return snapshot.available ? descendantsOf(pid, snapshot.parents) : undefined
}

export async function killTree(target: KillTreeTarget, opts?: KillTreeOptions): Promise<void> {
  const pid = killTreePid(target)
  if (pid === undefined || opts?.exited?.()) return
  const handle = killTreeHandle(target)

  if (process.platform === "win32") {
    if (await taskkill(pid)) return
    if (!opts?.exited?.()) signalOne(pid, "SIGTERM", handle)
    return
  }

  const tree = [...descendantsOf(pid, await parentMap()), pid]
  if (opts?.exited?.()) return

  const round = (signal: NodeJS.Signals) => {
    signalGroup(pid, signal)
    for (const each of tree) signalOne(each, signal, each === pid ? handle : undefined)
  }

  round("SIGTERM")
  await sleep(SIGKILL_TIMEOUT_MS)
  if (opts?.exited?.()) return
  round("SIGKILL")
}

export function killTreeSync(target: KillTreeTarget, opts?: KillTreeOptions): void {
  const pid = killTreePid(target)
  if (pid === undefined || opts?.exited?.()) return
  const handle = killTreeHandle(target)

  if (process.platform === "win32") {
    if (taskkillSync(pid)) return
    if (!opts?.exited?.()) signalOne(pid, "SIGTERM", handle)
    return
  }

  const tree = [...descendantsOf(pid, parentMapSync()), pid]
  const round = (signal: NodeJS.Signals) => {
    signalGroup(pid, signal)
    for (const each of tree) signalOne(each, signal, each === pid ? handle : undefined)
  }
  round("SIGTERM")
  round("SIGKILL")
}
