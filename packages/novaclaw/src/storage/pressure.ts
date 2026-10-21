export * as Pressure from "./pressure"

import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import nodePath from "node:path"
import { ResourcePressure } from "@novaclaw/schema/resource-pressure"
import { ProcessCommit } from "@novaclaw/core/util/process-commit"
import { Schema } from "effect"



export type MemorySource = "windows-commit" | "linux-cgroup-v2" | "linux-cgroup-v1" | "linux-meminfo"

export interface MemoryKnown {
  readonly known: true
  readonly source: MemorySource
  readonly crosscheck: string
  readonly usedBytes: number
  readonly limitBytes: number
}
export interface Unavailable {
  readonly known: false
  readonly reason: string
}
export type MemoryReading = MemoryKnown | Unavailable

export interface ProcessMemoryKnown {
  readonly known: true
  readonly rssBytes: number
  readonly crosscheck: string
}
export type ProcessMemoryReading = ProcessMemoryKnown | Unavailable

export interface DiskKnown {
  readonly known: true
  readonly path: string
  readonly measuredPath: string
  readonly freeBytes: number
  readonly totalBytes: number
}
export interface DiskUnavailable extends Unavailable {
  readonly path: string
}
export type DiskReading = DiskKnown | DiskUnavailable

export type Level = "ok" | "warning" | "floor" | "unknown"


export interface Line {
  readonly memoryUsedFraction: number
  readonly memoryFreeBytes: number
  readonly diskFreeBytes: number
}
export interface Thresholds {
  readonly warning: Line
  readonly floor: Line
}

const GIB = 1024 ** 3

export const DEFAULT_THRESHOLDS: Thresholds = {
  warning: { memoryUsedFraction: 0.75, memoryFreeBytes: 8 * GIB, diskFreeBytes: 2 * GIB },
  floor: { memoryUsedFraction: 0.9, memoryFreeBytes: 2 * GIB, diskFreeBytes: 512 * 1024 * 1024 },
}

const decodeConfigured = Schema.decodeUnknownOption(ResourcePressure.Info)

export type ThresholdsSource = "default" | "config" | "invalid"

export interface ResolvedThresholds {
  readonly thresholds: Thresholds
  readonly source: ThresholdsSource
}

export function resolveThresholds(stored: unknown): ResolvedThresholds {
  const decoded = stored === undefined ? undefined : decodeConfigured(stored)
  const value = decoded !== undefined && decoded._tag === "Some" ? decoded.value : undefined
  const line = (over: ResourcePressure.Level | undefined, base: Line): Line => ({
    memoryUsedFraction: over?.memory_used_fraction ?? base.memoryUsedFraction,
    memoryFreeBytes: over?.memory_free_bytes ?? base.memoryFreeBytes,
    diskFreeBytes: over?.disk_free_bytes ?? base.diskFreeBytes,
  })
  return {
    thresholds: {
      warning: line(value?.warning, DEFAULT_THRESHOLDS.warning),
      floor: line(value?.floor, DEFAULT_THRESHOLDS.floor),
    },
    source: decoded === undefined ? "default" : value === undefined ? "invalid" : "config",
  }
}

export const CONFIG_KEY = "resource_pressure"


export const WINDOWS_COMMIT_ARGV = ["-NoProfile", "-NonInteractive", "-Command"] as const
export const WINDOWS_COMMIT_SCRIPT =
  "$os = Get-CimInstance Win32_OperatingSystem; " +
  "Write-Output (($os.TotalVirtualMemorySize - $os.FreeVirtualMemory)); Write-Output $os.TotalVirtualMemorySize"

const WINDOWS_CROSSCHECK =
  'powershell -NoProfile -Command "$os = Get-CimInstance Win32_OperatingSystem; ' +
  '($os.TotalVirtualMemorySize - $os.FreeVirtualMemory), $os.TotalVirtualMemorySize"'

export function windowsMemory(stdout: string | undefined): MemoryReading {
  if (stdout === undefined)
    return { known: false, reason: "Windows commit charge is unavailable: the PowerShell CIM probe did not run." }
  const [usedKb, limitKb] = stdout
    .split(/\r?\n/)
    .map((line) => Number(line.trim()))
    .filter((value) => Number.isFinite(value) && value > 0)
  if (usedKb === undefined || limitKb === undefined)
    return {
      known: false,
      reason: "Windows commit charge is unavailable: Win32_OperatingSystem returned no usable commit figures.",
    }
  return {
    known: true,
    source: "windows-commit",
    crosscheck: WINDOWS_CROSSCHECK,
    usedBytes: usedKb * 1024,
    limitBytes: limitKb * 1024,
  }
}


export type FileReader = (path: string) => string | undefined

function parseKb(meminfo: string, key: string): number | undefined {
  const match = new RegExp(`^${key}:\\s+(\\d+)\\s+kB$`, "m").exec(meminfo)
  if (!match?.[1]) return undefined
  const value = Number(match[1])
  return Number.isFinite(value) ? value * 1024 : undefined
}

function cgroupV2Path(read: FileReader): string | undefined {
  const raw = read("/proc/self/cgroup")
  if (raw === undefined) return undefined
  for (const line of raw.split("\n")) {
    const [hierarchy, controllers, path] = line.split(":")
    if (hierarchy === "0" && controllers === "" && path) return path.trim()
  }
  return undefined
}

export function linuxMemory(read: FileReader): MemoryReading {
  const meminfo = read("/proc/meminfo")
  const memTotal = meminfo === undefined ? undefined : parseKb(meminfo, "MemTotal")

  const v2Path = cgroupV2Path(read)
  const scoped = v2Path === undefined || v2Path === "/" ? undefined : `/sys/fs/cgroup${v2Path}`
  for (const base of [scoped, "/sys/fs/cgroup"]) {
    if (base === undefined) continue
    const max = read(`${base}/memory.max`)?.trim()
    const current = read(`${base}/memory.current`)?.trim()
    if (max === undefined || current === undefined) continue
    if (max === "max") break
    const limitBytes = Number(max)
    const usedBytes = Number(current)
    if (!Number.isFinite(limitBytes) || !Number.isFinite(usedBytes) || limitBytes <= 0) continue
    return {
      known: true,
      source: "linux-cgroup-v2",
      crosscheck: `cat ${base}/memory.current ${base}/memory.max`,
      usedBytes,
      limitBytes,
    }
  }

  const v1Limit = Number(read("/sys/fs/cgroup/memory/memory.limit_in_bytes")?.trim())
  const v1Used = Number(read("/sys/fs/cgroup/memory/memory.usage_in_bytes")?.trim())
  const v1Capped =
    Number.isFinite(v1Limit) && v1Limit > 0 && v1Limit < 2 ** 53 && (memTotal === undefined || v1Limit < memTotal)
  if (v1Capped && Number.isFinite(v1Used))
    return {
      known: true,
      source: "linux-cgroup-v1",
      crosscheck: "cat /sys/fs/cgroup/memory/memory.usage_in_bytes /sys/fs/cgroup/memory/memory.limit_in_bytes",
      usedBytes: v1Used,
      limitBytes: v1Limit,
    }

  if (meminfo === undefined || memTotal === undefined)
    return { known: false, reason: "Linux memory is unavailable: /proc/meminfo could not be read." }
  const memAvailable = parseKb(meminfo, "MemAvailable")
  if (memAvailable === undefined)
    return { known: false, reason: "Linux memory is unavailable: /proc/meminfo reports no MemAvailable." }
  const swapTotal = parseKb(meminfo, "SwapTotal") ?? 0
  const swapFree = parseKb(meminfo, "SwapFree") ?? 0
  const limitBytes = memTotal + swapTotal
  return {
    known: true,
    source: "linux-meminfo",
    crosscheck: "grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo",
    usedBytes: Math.max(0, limitBytes - (memAvailable + swapFree)),
    limitBytes,
  }
}

export const DARWIN_MEMORY: Unavailable = {
  known: false,
  reason:
    "macOS memory headroom is not measured yet: the OS compresses memory, so free pages do not predict " +
    "exhaustion and a number derived from them would be misleading. Disk headroom is still measured.",
}

const UNSUPPORTED_MEMORY = (platform: string): Unavailable => ({
  known: false,
  reason:
    `Memory headroom is not measured on ${platform}: ` +
    `no commit-charge equivalent is implemented for this platform.`,
})


const readFileOrUndefined: FileReader = (path) => {
  try {
    return fs.readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}

export function memorySync(): MemoryReading {
  if (process.platform === "win32") {
    const proc = spawnSync("powershell", [...WINDOWS_COMMIT_ARGV, WINDOWS_COMMIT_SCRIPT], {
      encoding: "utf8",
      timeout: 15_000,
      windowsHide: true,
    })
    return windowsMemory(proc.status === 0 && proc.stdout ? proc.stdout : undefined)
  }
  if (process.platform === "linux") return linuxMemory(readFileOrUndefined)
  if (process.platform === "darwin") return DARWIN_MEMORY
  return UNSUPPORTED_MEMORY(process.platform)
}

export const MEMORY_PROBE_TIMEOUT_MS = 10_000

function windowsMemoryAsync(): Promise<MemoryReading> {
  return new Promise((resolve) => {
    let stdout = ""
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (value: MemoryReading) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }
    try {
      const child = spawn("powershell", [...WINDOWS_COMMIT_ARGV, WINDOWS_COMMIT_SCRIPT], {
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      })
      timer = setTimeout(() => {
        child.kill()
        done({
          known: false,
          reason:
            `Windows commit charge is unavailable: ` +
            `the PowerShell CIM probe did not answer within ${MEMORY_PROBE_TIMEOUT_MS} ms.`,
        })
      }, MEMORY_PROBE_TIMEOUT_MS)
      timer.unref?.()
      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => (stdout += chunk))
      child.on("error", () => done(windowsMemory(undefined)))
      child.on("close", (code) => done(windowsMemory(code === 0 && stdout ? stdout : undefined)))
    } catch {
      done(windowsMemory(undefined))
    }
  })
}

export const MEMORY_CACHE_MS = 3_000

export const HOST_MEMORY_CACHE_MS = 60_000

let cached: { readonly at: number; readonly value: MemoryReading } | undefined
let inflight: Promise<MemoryReading> | undefined
const processCached = new Map<
  number,
  { readonly at: number; readonly value?: ProcessMemoryReading; readonly inflight?: Promise<ProcessMemoryReading> }
>()

export function resetMemoryCache(): void {
  cached = undefined
  inflight = undefined
  processCached.clear()
}

export function memory(now: () => number = Date.now): Promise<MemoryReading> {
  const at = now()
  if (cached && at - cached.at < HOST_MEMORY_CACHE_MS) return Promise.resolve(cached.value)
  if (inflight) return inflight
  const probe =
    process.platform === "win32"
      ? windowsMemoryAsync()
      : Promise.resolve(
          process.platform === "linux"
            ? linuxMemory(readFileOrUndefined)
            : process.platform === "darwin"
              ? DARWIN_MEMORY
              : UNSUPPORTED_MEMORY(process.platform),
        )
  inflight = probe
    .catch(
      (cause): MemoryReading => ({
        known: false,
        reason: `Memory headroom is unavailable: the probe failed (${String(cause)}).`,
      }),
    )
    .then((value) => {
      cached = { at: now(), value }
      inflight = undefined
      return value
    })
  return inflight
}

export function processMemory(pid: number | undefined): Promise<ProcessMemoryReading> {
  if (!Number.isSafeInteger(pid) || !pid || pid <= 0)
    return Promise.resolve({
      known: false,
      reason: "Process memory is unavailable: no running process id was reported.",
    })
  if (pid === process.pid)
    return Promise.resolve({
      known: true,
      rssBytes: process.memoryUsage().rss,
      crosscheck: process.platform === "linux" ? `grep VmRSS /proc/${pid}/status` : `Get-Process -Id ${pid}`,
    })
  const now = Date.now()
  const previous = processCached.get(pid)
  if (previous?.value !== undefined && now - previous.at < MEMORY_CACHE_MS) return Promise.resolve(previous.value)
  if (previous?.inflight !== undefined) return previous.inflight

  const probe = ProcessCommit.read(pid).then(
    (reading): ProcessMemoryReading =>
      reading
        ? {
            known: true,
            rssBytes: reading.bytes,
            crosscheck:
              reading.metric === "commit"
                ? `Get-Process -Id ${pid} | Select-Object PagedMemorySize64`
                : `Get-Process -Id ${pid} | Select-Object WorkingSet64`,
          }
        : { known: false, reason: `Process memory for pid ${pid} could not be measured from outside the process.` },
  )
  processCached.set(pid, { at: now, inflight: probe })
  void probe.then(
    (value) => processCached.set(pid, { at: Date.now(), value }),
    () => processCached.delete(pid),
  )
  return probe
}


export type Statfs = (path: string) => { bsize: number; blocks: number; bavail: number }

export function disk(target: string, statfs: Statfs = fs.statfsSync as unknown as Statfs): DiskReading {
  let stat: { bsize: number; blocks: number; bavail: number } | undefined
  let measuredPath = target
  let lastCause: unknown
  for (let probe = target; ; ) {
    try {
      stat = statfs(probe)
      measuredPath = probe
      break
    } catch (cause) {
      lastCause = cause
      const parent = nodePath.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
  }
  if (stat === undefined)
    return { known: false, path: target, reason: `Disk headroom for ${target} is unavailable: ${String(lastCause)}.` }
  if (!Number.isFinite(stat.bsize) || stat.bsize <= 0)
    return {
      known: false,
      path: target,
      reason: `Disk headroom for ${target} is unavailable: the filesystem reported no block size.`,
    }
  if (!Number.isFinite(stat.bavail) || stat.bavail < 0 || !Number.isFinite(stat.blocks) || stat.blocks < 0)
    return {
      known: false,
      path: target,
      reason: `Disk headroom for ${target} is unavailable: the filesystem reported no block counts.`,
    }
  return {
    known: true,
    path: target,
    measuredPath,
    freeBytes: stat.bavail * stat.bsize,
    totalBytes: stat.blocks * stat.bsize,
  }
}


export function memoryLevel(reading: MemoryReading, thresholds: Thresholds): Level {
  if (!reading.known) return "unknown"
  if (reading.limitBytes <= 0) return "unknown"
  const used = reading.usedBytes / reading.limitBytes
  const free = Math.max(0, reading.limitBytes - reading.usedBytes)
  if (used >= thresholds.floor.memoryUsedFraction && free <= thresholds.floor.memoryFreeBytes) return "floor"
  if (used >= thresholds.warning.memoryUsedFraction && free <= thresholds.warning.memoryFreeBytes) return "warning"
  return "ok"
}

export function diskLevel(reading: DiskReading, thresholds: Thresholds): Level {
  if (!reading.known) return "unknown"
  if (reading.freeBytes <= thresholds.floor.diskFreeBytes) return "floor"
  if (reading.freeBytes <= thresholds.warning.diskFreeBytes) return "warning"
  return "ok"
}

const RANK: Record<Level, number> = { unknown: -1, ok: 0, warning: 1, floor: 2 }

export interface Report {
  readonly memory: MemoryReading
  readonly disks: readonly DiskReading[]
  readonly thresholds: Thresholds
  readonly thresholdsSource: ThresholdsSource
  readonly level: Level
  readonly unavailable: readonly string[]
}

export function report(input: {
  readonly memory: MemoryReading
  readonly disks: readonly DiskReading[]
  readonly thresholds: ResolvedThresholds
}): Report {
  const thresholds = input.thresholds.thresholds
  const levels = [memoryLevel(input.memory, thresholds), ...input.disks.map((entry) => diskLevel(entry, thresholds))]
  const known = levels.filter((level) => level !== "unknown")
  const unavailable = [
    ...(input.memory.known ? [] : [input.memory.reason]),
    ...input.disks.flatMap((entry) => (entry.known ? [] : [entry.reason])),
    ...(input.thresholds.source === "invalid"
      ? [`The stored \`${CONFIG_KEY}\` setting could not be read, so the shipped default thresholds are in force.`]
      : []),
  ]
  return {
    memory: input.memory,
    disks: input.disks,
    thresholds,
    thresholdsSource: input.thresholds.source,
    level: known.length === 0 ? "unknown" : known.reduce((worst, next) => (RANK[next] > RANK[worst] ? next : worst)),
    unavailable,
  }
}
