#!/usr/bin/env bun
import { spawnSync } from "node:child_process"

import { heavyJobLabels } from "./heavy-guard"


export const KEEP_ENV = "NOVACLAW_KEEP_SERVERS"

const SERVER_PATTERNS: Array<{ label: string; match: RegExp }> = [
  {
    label: "a NovaClaw serve backend",
    match: /packages[\\/]novaclaw[\\/]src[\\/]index\.ts|--cwd\s+packages[\\/]novaclaw\b[^\n]*\bsrc[\\/]index\.ts/i,
  },
  { label: "a NovaClaw serve child", match: /--no-supervise/i },
  { label: "the app's vite dev server", match: /--cwd\s+packages[\\/]app\s+dev|[\\/]vite[\\/]bin[\\/]vite\.js/i },
]

const SERVER_EXECUTABLES = /^(bun|node)\.exe$/i

export function strayServerLabel(name: string, commandLine: string): string | undefined {
  if (!SERVER_EXECUTABLES.test(name.trim())) return undefined
  if (/stray-servers|heavy-guard|Get-CimInstance|Win32_Process/i.test(commandLine)) return undefined
  if (heavyJobLabels(name, commandLine).length > 0) return undefined
  return SERVER_PATTERNS.find((entry) => entry.match.test(commandLine))?.label
}

export type StrayServer = { readonly pid: number; readonly label: string; readonly commandLine: string }

export function findStrayServers(): StrayServer[] {
  if (process.platform !== "win32") return []
  const script =
    "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine } | " +
    'ForEach-Object { "$($_.ProcessId)`t$($_.Name)`t$($_.CommandLine)" }'
  const proc = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (proc.status !== 0 || !proc.stdout) return []
  const found: StrayServer[] = []
  for (const line of proc.stdout.split(/\r?\n/)) {
    const [pidText, name, ...rest] = line.split("\t")
    if (pidText === undefined || name === undefined || rest.length === 0) continue
    const pid = Number(pidText.trim())
    const commandLine = rest.join("\t")
    if (!Number.isFinite(pid) || pid === process.pid || pid === process.ppid) continue
    const label = strayServerLabel(name, commandLine)
    if (label) found.push({ pid, label, commandLine })
  }
  return found
}

function terminate(pid: number): boolean {
  const proc = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Invoke-CimMethod -MethodName Terminate).ReturnValue`,
    ],
    { encoding: "utf8", timeout: 30_000 },
  )
  return proc.status === 0 && /^0\s*$/m.test(proc.stdout ?? "")
}

export type SweepResult = { readonly killed: StrayServer[]; readonly failed: StrayServer[]; readonly skipped: boolean }

export function sweepStrayServers(input: {
  readonly reason: string
  readonly log?: (line: string) => void
}): SweepResult {
  const log = input.log ?? ((line: string) => console.log(line))
  if (process.env[KEEP_ENV]) {
    log(`servers: keeping any running backends (${KEEP_ENV} is set)`)
    return { killed: [], failed: [], skipped: true }
  }
  const strays = findStrayServers()
  if (strays.length === 0) return { killed: [], failed: [], skipped: false }
  log(`servers: ${strays.length} idle backend(s) found before ${input.reason} — sweeping.`)
  const killed: StrayServer[] = []
  const failed: StrayServer[] = []
  for (const stray of strays) {
    if (terminate(stray.pid)) {
      killed.push(stray)
      log(`  killed ${stray.pid}  ${stray.label}  ${stray.commandLine.slice(0, 120)}`)
    } else {
      failed.push(stray)
      log(`  COULD NOT KILL ${stray.pid}  ${stray.label} — it may hold a file lock or a port`)
    }
  }
  if (failed.length)
    log(`servers: ${failed.length} survived the sweep; a build that needs their files will still fail.`)
  return { killed, failed, skipped: false }
}

if (import.meta.main) {
  sweepStrayServers({ reason: process.argv[2] ?? "starting a dev server" })
  process.exit(0)
}
