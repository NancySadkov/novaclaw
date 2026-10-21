import { spawnSync } from "node:child_process"
import os from "node:os"

import { writeDiagnostic } from "./diagnostic"

const COMMIT_CEILING = 0.75
const DEFAULT_MIN_FREE_BYTES = 6 * 1024 ** 3

export function hasEnoughFreeMemory(freeBytes: number, minimumFreeBytes: number = DEFAULT_MIN_FREE_BYTES): boolean {
  return Number.isFinite(freeBytes) && freeBytes >= minimumFreeBytes
}

export function hasEnoughCommitCapacity(usedBytes: number, limitBytes: number, reservationBytes?: number): boolean {
  if (!Number.isFinite(usedBytes) || usedBytes < 0 || !Number.isFinite(limitBytes) || limitBytes <= 0) return false
  if (reservationBytes === undefined) return usedBytes / limitBytes <= COMMIT_CEILING
  return Number.isFinite(reservationBytes) && reservationBytes > 0 && usedBytes + reservationBytes <= limitBytes * 0.9
}

export interface Verdict {
  readonly ok: boolean
  readonly reason?: string
  readonly detail?: string
}

export interface Options {
  readonly allowOverride?: boolean
  readonly requireMeasurement?: boolean
  readonly minimumFreeBytes?: number
  readonly committedReservationBytes?: number
  readonly ownWorkInFlight?: boolean
}

export function bypassesGuard(
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  options: Options,
): boolean {
  return (
    options.allowOverride !== false &&
    (argv.includes("--force") || environment.NOVACLAW_SKIP_HEAVY_GUARD === "1" || environment.CI === "true")
  )
}

export interface MemoryHeadroom {
  readonly residentBytes: number
  readonly commitBytes: number
}

export function hostCommitPct(): number | undefined {
  if (process.platform !== "win32") return undefined
  const commit = windowsCommit()
  if (!commit || commit.limitGb <= 0) return undefined
  return Math.round((commit.usedGb / commit.limitGb) * 100)
}

export function commitLimitMb(): number | undefined {
  if (process.platform !== "win32") return undefined
  const commit = windowsCommit()
  if (!commit || commit.limitGb <= 0) return undefined
  return Math.floor(commit.limitGb * 1024)
}

export function memoryHeadroom(): MemoryHeadroom | undefined {
  const free = os.freemem()
  if (process.platform !== "win32")
    return Number.isFinite(free) && free > 0 ? { residentBytes: free, commitBytes: free } : undefined
  const commit = windowsCommit()
  if (!commit) return undefined
  const commitFree = (commit.limitGb - commit.usedGb) * 1024 ** 3
  if (!Number.isFinite(free) || free <= 0 || !Number.isFinite(commitFree)) return undefined
  return { residentBytes: Math.max(0, free), commitBytes: Math.max(0, commitFree) }
}

export function topConsumers(limit = 5): string[] {
  if (process.platform !== "win32") return []
  const script =
    "Get-Process | Sort-Object -Property PagedMemorySize64 -Descending | Select-Object -First " +
    `${limit} | ForEach-Object { "$($_.ProcessName)\`t$([Math]::Round($_.PagedMemorySize64/1MB))" }`
  const proc = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    timeout: 15_000,
  })
  if (proc.status !== 0 || !proc.stdout) return []
  const rows: string[] = []
  for (const line of proc.stdout.split(/\r?\n/)) {
    const [name, mb] = line.split("\t")
    if (!name?.trim() || !mb?.trim()) continue
    rows.push(`${name.trim()} ${mb.trim()} MB`)
  }
  return rows
}

const COMMIT_PROBE_ATTEMPTS = 3
const COMMIT_CACHE_MS = 1_000
let commitCache: { readonly at: number; readonly value: { usedGb: number; limitGb: number } | undefined } | undefined

function windowsCommitOnce(): { usedGb: number; limitGb: number } | undefined {
  const script =
    "$os = Get-CimInstance Win32_OperatingSystem; " +
    "Write-Output (($os.TotalVirtualMemorySize - $os.FreeVirtualMemory)); Write-Output $os.TotalVirtualMemorySize"
  const proc = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    timeout: 15_000,
  })
  if (proc.status !== 0 || !proc.stdout) return undefined
  const [usedKb, limitKb] = proc.stdout
    .split(/\r?\n/)
    .map((l) => Number(l.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
  if (usedKb === undefined || limitKb === undefined) return undefined
  return { usedGb: (usedKb * 1024) / 1024 ** 3, limitGb: (limitKb * 1024) / 1024 ** 3 }
}

function windowsCommit(): { usedGb: number; limitGb: number } | undefined {
  const now = Date.now()
  if (commitCache !== undefined && now - commitCache.at < COMMIT_CACHE_MS) return commitCache.value
  for (let attempt = 1; attempt <= COMMIT_PROBE_ATTEMPTS; attempt++) {
    const reading = windowsCommitOnce()
    if (reading) {
      commitCache = { at: Date.now(), value: reading }
      return reading
    }
    if (attempt < COMMIT_PROBE_ATTEMPTS) {
      process.stdout.write(
        `  commit-pressure probe attempt ${attempt}/${COMMIT_PROBE_ATTEMPTS} did not answer — retrying\n`,
      )
      spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Milliseconds 1000"], {
        timeout: 5_000,
      })
    }
  }
  commitCache = { at: Date.now(), value: undefined }
  return undefined
}

const HEAVY_PATTERNS: Array<{ label: string; match: RegExp }> = [
  { label: "a desktop build controller", match: /script[\\/]bounded-build\.ts/i },
  { label: "an electron-builder package step", match: /electron-builder|app-builder/i },
  { label: "an electron-vite build", match: /electron-vite\s+build/i },
  { label: "a desktop prebuild (server sidecar bundle)", match: /scripts[\\/]prebuild\.ts|script[\\/]build-node\.ts/i },
  { label: "a CLI binary build", match: /packages[\\/]novaclaw[\\/]script[\\/]build\.ts/i },
  { label: "another test suite run", match: /script[\\/]test\.ts/i },
  { label: "a typecheck (tsgo)", match: /tsgo/i },
  { label: "a local llama.cpp model server", match: /llama-server/i },
]

const HEAVY_EXECUTABLES = /^(bun|node|electron|app-builder|tsgo|tsgo-.*|llama-server)\.exe$/i

const isBunTestUnit = (name: string, commandLine: string): boolean =>
  /^bun(\.exe)?$/i.test(name.trim()) && /^(?:"[^"]*"|\S+)\s+test(?:\s|$)/.test(commandLine.trim())

export function heavyJobLabels(name: string, commandLine: string): string[] {
  if (/^(powershell|pwsh)\.exe$/i.test(name.trim()))
    return !/(?:^|\s)-(?:Command|EncodedCommand)(?:\s|$)/i.test(commandLine) &&
      /(?:^|\s)-File\s+(?:"[^"]*[\\/]script[\\/]bounded-build\.ps1"|[^\s"]*[\\/]script[\\/]bounded-build\.ps1)(?:\s|$)/i.test(
        commandLine,
      )
      ? ["a desktop build controller"]
      : []
  if (!HEAVY_EXECUTABLES.test(name.trim())) return []
  if (/heavy-guard|Get-CimInstance|Win32_Process/i.test(commandLine)) return []
  if (isBunTestUnit(name, commandLine)) return []
  return HEAVY_PATTERNS.filter((entry) => entry.match.test(commandLine)).map((entry) => entry.label)
}

function windowsHeavyJobs(): string[] {
  const script =
    "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine } | " +
    'ForEach-Object { "$($_.ProcessId)`t$($_.Name)`t$($_.CommandLine)" }'
  const proc = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (proc.status !== 0 || !proc.stdout) return []
  const found = new Set<string>()
  for (const line of proc.stdout.split(/\r?\n/)) {
    const [pidText, name, ...rest] = line.split("\t")
    if (pidText === undefined || name === undefined || rest.length === 0) continue
    const pid = Number(pidText.trim())
    const cmd = rest.join("\t")
    if (!Number.isFinite(pid) || pid === process.pid || pid === process.ppid) continue
    for (const label of heavyJobLabels(name, cmd)) found.add(`${label} (pid ${pid})`)
  }
  return [...found]
}

export function check(argv: readonly string[] = process.argv, options: Options = {}): Verdict {
  if (bypassesGuard(argv, process.env, options)) return { ok: true }

  if (process.platform === "win32") {
    const jobs = windowsHeavyJobs()
    if (jobs.length)
      return {
        ok: false,
        reason: "another heavy job is already running on this machine",
        detail:
          `Found: ${jobs.join(", ")}.\n` +
          `Running a build and the suite together drove commit charge to 58 GB of a 44.7 GB limit on\n` +
          `2026-07-27 and wall-clock-killed core at 150s — a FALSE failure, plus SSD wear from swapping.\n` +
          `Stop the listed job (including NovaClaw's local model, if named), then re-run. ` +
          `The test runner has no force override because a red test is better than an OOM.`,
      }

    if (options.ownWorkInFlight) return { ok: true }

    const commit = windowsCommit()
    if (!commit && options.requireMeasurement)
      return {
        ok: false,
        reason: "Windows commit pressure could not be measured",
        detail:
          `NovaClaw could not read Win32_OperatingSystem.TotalVirtualMemorySize/FreeVirtualMemory ` +
          `on ${COMMIT_PROBE_ATTEMPTS} attempts a second apart.\n` +
          `The test runner fails closed because running a memory-heavy test without the crash-predicting ` +
          `measurement would only guess that the machine is safe.\n` +
          `THE RUN HAS STOPPED — this is not a slow unit. If WMI answers now ` +
          `(\`Get-CimInstance Win32_OperatingSystem\`), it was a transient miss and a re-run will pass.`,
      }
    if (
      commit &&
      !hasEnoughCommitCapacity(commit.usedGb * 1024 ** 3, commit.limitGb * 1024 ** 3, options.committedReservationBytes)
    )
      return {
        ok: false,
        reason: "the machine is already low on memory",
        detail:
          `Commit charge is ${commit.usedGb.toFixed(1)} GB of ${commit.limitGb.toFixed(1)} GB ` +
          (options.committedReservationBytes === undefined
            ? `(${((100 * commit.usedGb) / commit.limitGb).toFixed(0)}%, ceiling ${COMMIT_CEILING * 100}%).\n`
            : `and the bounded build reserves ${(options.committedReservationBytes / 1024 ** 3).toFixed(2)} GB within a 90% ceiling.\n`) +
          `Close what you can (stray bun/node processes are the usual culprits — see AGENTS.md #8) and\n` +
          `re-run. Starting now risks a wall-clock kill that looks like a real test failure.`,
      }
    const freeBytes = os.freemem()
    const minimumFreeBytes = options.minimumFreeBytes ?? DEFAULT_MIN_FREE_BYTES
    if (!hasEnoughFreeMemory(freeBytes, minimumFreeBytes))
      return {
        ok: false,
        reason: "the machine does not have enough immediately available RAM",
        detail:
          `Only ${(freeBytes / 1024 ** 3).toFixed(1)} GB RAM is available; a guarded build or test needs ` +
          `at least ${(minimumFreeBytes / 1024 ** 3).toFixed(1)} GB before it starts.\n` +
          `Close memory-heavy applications or stop an unused local model, then re-run. The guard refuses ` +
          `before Windows is forced into sustained paging.`,
      }
    return { ok: true }
  }

  if (options.ownWorkInFlight) return { ok: true }
  const freeFraction = os.freemem() / os.totalmem()
  if (freeFraction < 0.08)
    return {
      ok: false,
      reason: "the machine is already low on memory",
      detail: `Only ${(os.freemem() / 1024 ** 3).toFixed(1)} GB of ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB RAM is free.`,
    }
  return { ok: true }
}

export function enforce(label: string, argv: readonly string[] = process.argv, options: Options = {}): void {
  const verdict = check(argv, options)
  if (verdict.ok) return
  writeDiagnostic(`\n\x1b[31mRefusing to start ${label}: ${verdict.reason}.\x1b[0m\n${verdict.detail ?? ""}\n\n`)
  process.exit(2)
}
