export * as ProcessClaim from "./process-claim"

import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { uptime } from "node:os"

export interface Claim {
  readonly pid: number
  readonly startedAt: number
}

export const BOOT_SLACK_MS = 60_000
export const CREATION_SLACK_MS = 2_000
const QUERY_TIMEOUT_MS = 8_000
const CREATED_CACHE_MS = 30_000
const FILETIME_UNIX_EPOCH_MS = 11_644_473_600_000
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const LINUX_CLOCK_TICKS = 100

export const bootedAt = (now: number = Date.now(), upSeconds: number = uptime()): number => now - upSeconds * 1000

export const pidAlive = (pid: number): boolean => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

export const mine = (): Claim => ({ pid: process.pid, startedAt: Date.now() })

export const linuxCreatedAt = (stat: string, booted: number): number | undefined => {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
  const ticks = Number(fields[19])
  return Number.isFinite(ticks) ? booted + (ticks * 1000) / LINUX_CLOCK_TICKS : undefined
}

interface Kernel {
  readonly open: (access: number, inherit: number, pid: number) => unknown
  readonly times: (handle: unknown, creation: Buffer, exit: Buffer, kernel: Buffer, user: Buffer) => number
  readonly close: (handle: unknown) => number
}

interface BunFFI {
  readonly FFIType: { readonly u32: number; readonly i32: number; readonly ptr: number }
  readonly ptr: (buffer: Buffer) => unknown
  readonly dlopen: (
    path: string,
    symbols: Record<string, { readonly args: readonly number[]; readonly returns: number }>,
  ) => { readonly symbols: Record<string, ((...args: unknown[]) => unknown) | undefined> }
}

let kernel: Kernel | null | undefined

const loadKernel = (): Kernel | undefined => {
  if (kernel !== undefined) return kernel ?? undefined
  kernel = null
  if (process.platform !== "win32" || (globalThis as { readonly Bun?: unknown }).Bun === undefined) return undefined
  try {
    const ffi = require("bun:ffi") as BunFFI
    const library = ffi.dlopen("kernel32.dll", {
      OpenProcess: { args: [ffi.FFIType.u32, ffi.FFIType.i32, ffi.FFIType.u32], returns: ffi.FFIType.ptr },
      GetProcessTimes: {
        args: [ffi.FFIType.ptr, ffi.FFIType.ptr, ffi.FFIType.ptr, ffi.FFIType.ptr, ffi.FFIType.ptr],
        returns: ffi.FFIType.i32,
      },
      CloseHandle: { args: [ffi.FFIType.ptr], returns: ffi.FFIType.i32 },
    })
    const symbols = library.symbols
    kernel = {
      open: (access, inherit, pid) => symbols["OpenProcess"]!(access, inherit, pid),
      times: (handle, creation, exit, kernelTime, user) =>
        Number(
          symbols["GetProcessTimes"]!(handle, ffi.ptr(creation), ffi.ptr(exit), ffi.ptr(kernelTime), ffi.ptr(user)),
        ),
      close: (handle) => Number(symbols["CloseHandle"]!(handle)),
    }
  } catch {
    kernel = null
  }
  return kernel ?? undefined
}

const windowsCreatedAtNative = (pid: number): number | undefined => {
  const api = loadKernel()
  if (api === undefined) return undefined
  const handle = api.open(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
  if (handle === null || handle === 0) return undefined
  try {
    const creation = Buffer.alloc(8)
    if (!api.times(handle, creation, Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8))) return undefined
    return Number(creation.readBigUInt64LE(0) / 10_000n) - FILETIME_UNIX_EPOCH_MS
  } finally {
    api.close(handle)
  }
}

const numberFrom = (text: string): number | undefined => {
  const value = Number(text.trim())
  return text.trim() !== "" && Number.isFinite(value) ? value : undefined
}

const windowsCreatedAtQuery = (pid: number): number | undefined => {
  const script =
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; ` +
    `if ($p) { [DateTimeOffset]::new($p.CreationDate).ToUnixTimeMilliseconds() }`
  const answer = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    timeout: QUERY_TIMEOUT_MS,
    windowsHide: true,
  })
  return answer.status === 0 ? numberFrom(answer.stdout ?? "") : undefined
}

const posixCreatedAt = (pid: number): number | undefined => {
  const answer = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: QUERY_TIMEOUT_MS })
  if (answer.status !== 0) return undefined
  const parsed = Date.parse((answer.stdout ?? "").trim())
  return Number.isFinite(parsed) ? parsed : undefined
}

const remembered = new Map<number, { readonly created: number | undefined; readonly at: number }>()

export const createdAt = (pid: number): number | undefined => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined
  const known = remembered.get(pid)
  if (known !== undefined && Date.now() - known.at < CREATED_CACHE_MS) return known.created
  const created = queryCreatedAt(pid)
  remembered.set(pid, { created, at: Date.now() })
  return created
}

const queryCreatedAt = (pid: number): number | undefined => {
  try {
    if (process.platform === "linux") return linuxCreatedAt(readFileSync(`/proc/${pid}/stat`, "utf8"), bootedAt())
    if (process.platform === "win32") return windowsCreatedAtNative(pid) ?? windowsCreatedAtQuery(pid)
    return posixCreatedAt(pid)
  } catch {
    return undefined
  }
}

export interface Probe {
  readonly alive: (pid: number) => boolean
  readonly bootedAt: number
  readonly createdAt?: (pid: number) => number | undefined
}

export const held = (
  claim: Claim,
  probe: Probe = { alive: pidAlive, bootedAt: bootedAt(), createdAt },
): boolean => {
  if (claim.startedAt < probe.bootedAt - BOOT_SLACK_MS) return false
  if (!probe.alive(claim.pid)) {
    remembered.delete(claim.pid)
    return false
  }
  const created = probe.createdAt?.(claim.pid)
  return created === undefined || created <= claim.startedAt + CREATION_SLACK_MS
}
