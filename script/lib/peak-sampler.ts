import { spawn, type ChildProcess } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import os from "node:os"
import { join } from "node:path"

export interface Sample {
  readonly treeMb?: number
  readonly workingSetMb?: number
  readonly hostCommitPct?: number
  readonly foreignMb?: number
  readonly ticks: number
  readonly ownTicks: number
}

export interface Sampler {
  readonly window: (fromMs: number, toMs: number) => Sample
  readonly stop: () => void
}

const INERT: Sampler = { window: () => ({ ticks: 0, ownTicks: 0 }), stop: () => {} }

const INTERVAL_MS = 200

export const MAX_TICKS = (60 * 60 * 1000) / INTERVAL_MS

export const WINDOWS_LOOP = (file: string, rootPid: number, maxTicks: number = MAX_TICKS) =>
  [
    `$f = '${file}'; $root = ${rootPid}; $maxTicks = ${maxTicks}; $tick = 0`,
    "while ($tick -lt $maxTicks) {",
    "  $tick = $tick + 1",
    "  if (-not (Get-Process -Id $root -ErrorAction SilentlyContinue)) { break }",
    "  $ms = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()",
    "  $hc = 0",
    "  $o = Get-CimInstance Win32_OperatingSystem",
    "  if ($o.TotalVirtualMemorySize -gt 0) { $hc = [int](100 * ($o.TotalVirtualMemorySize - $o.FreeVirtualMemory) / $o.TotalVirtualMemorySize) }",
    "  $parts = @()",
    "  foreach ($p in (Get-Process bun -ErrorAction SilentlyContinue)) {",
    "    if ($p.Id -eq $root) { continue }",
    "    $st = -1",
    "    try { $st = ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() } catch { $st = -1 }",
    "    $parts += ('{0},{1},{2},{3}' -f $p.Id, $st, [int]($p.PagedMemorySize64 / 1MB), [int]($p.WorkingSet64 / 1MB))",
    "  }",
    "  Add-Content -Path $f -Value ('{0} {1} {2}' -f $ms, $hc, ($parts -join ' ')) -ErrorAction SilentlyContinue",
    `  Start-Sleep -Milliseconds ${INTERVAL_MS}`,
    "}",
  ].join("\n")

export const POSIX_LOOP = (file: string, rootPid: number, maxTicks: number = MAX_TICKS) =>
  [
    `f='${file}'; root=${rootPid}; maxTicks=${maxTicks}; tick=0`,
    'while [ "$tick" -lt "$maxTicks" ]; do',
    "  tick=$((tick+1))",
    '  kill -0 "$root" 2>/dev/null || break',
    "  now=$(date +%s%3N)",
    "  hc=0",
    "  if [ -r /proc/meminfo ]; then",
    "    hc=$(awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{ if (t>0) print int(100*(t-a)/t); else print 0 }' /proc/meminfo)",
    "  fi",
    `  procs=$(ps -eo pid=,rss=,etimes=,comm= | awk -v root="$root" -v now="$now" '$4 ~ /(^|\\/)bun$/ && $1 != root { printf "%s,%s,%s,%s ", $1, now - ((int($3)+1)*1000), int($2/1024), int($2/1024) }')`,
    `  printf '%s %s %s\\n' "$now" "\${hc:-0}" "$procs" >> "$f"`,
    `  sleep ${INTERVAL_MS / 1000}`,
    "done",
  ].join("\n")

const num = (s: string | undefined): number | undefined => {
  if (s === undefined) return undefined
  const n = Number(s)
  return Number.isFinite(n) ? n : undefined
}

export function attribute(timeline: string, fromMs: number, toMs: number): Sample {
  let treeMb = 0
  let workingSetMb = 0
  let foreignMb = 0
  let hostCommitPct = 0
  let ticks = 0
  let ownTicks = 0
  for (const line of timeline.split("\n")) {
    const fields = line.trim().split(/\s+/).filter(Boolean)
    const ts = num(fields[0])
    if (ts === undefined || ts < fromMs || ts > toMs) continue
    ticks++
    hostCommitPct = Math.max(hostCommitPct, num(fields[1]) ?? 0)
    let own = 0
    let ownWorkingSet = 0
    let foreign = 0
    let sawOwn = false
    for (const entry of fields.slice(2)) {
      const [, startRaw, mbRaw, workingSetRaw] = entry.split(",")
      const startMs = num(startRaw)
      const mb = num(mbRaw)
      const resident = num(workingSetRaw)
      if (startMs === undefined || mb === undefined || resident === undefined) continue
      if (startMs >= 0 && startMs >= fromMs) {
        own += mb
        ownWorkingSet += resident
        sawOwn = true
      } else foreign += mb
    }
    if (sawOwn) ownTicks++
    treeMb = Math.max(treeMb, own)
    workingSetMb = Math.max(workingSetMb, ownWorkingSet)
    foreignMb = Math.max(foreignMb, foreign)
  }
  if (ticks === 0) return { ticks: 0, ownTicks: 0 }
  return {
    ticks,
    ownTicks,
    ...(treeMb > 0 ? { treeMb } : {}),
    ...(workingSetMb > 0 ? { workingSetMb } : {}),
    ...(foreignMb > 0 ? { foreignMb } : {}),
    ...(hostCommitPct > 0 ? { hostCommitPct } : {}),
  }
}

export function start(): Sampler {
  let dir: string
  try {
    dir = mkdtempSync(join(os.tmpdir(), "novaclaw-peak-"))
  } catch {
    return INERT
  }
  const file = join(dir, "timeline.txt")
  let child: ChildProcess
  try {
    child =
      process.platform === "win32"
        ? spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LOOP(file, process.pid)], {
            stdio: "ignore",
            windowsHide: true,
          })
        : spawn("sh", ["-c", POSIX_LOOP(file, process.pid)], { stdio: "ignore" })
  } catch {
    rmSync(dir, { recursive: true, force: true })
    return INERT
  }

  let stopped = false
  const onExit = () => sampler.stop()
  const sampler: Sampler = {
    window: (fromMs, toMs) => {
      let timeline: string
      try {
        timeline = readFileSync(file, "utf8")
      } catch {
        return { ticks: 0, ownTicks: 0 }
      }
      return attribute(timeline, fromMs, toMs)
    },
    stop: () => {
      if (stopped) return
      stopped = true
      process.removeListener("exit", onExit)
      try {
        child.kill("SIGKILL")
      } catch {
        /* already gone */
      }
      rmSync(dir, { recursive: true, force: true })
    },
  }
  process.once("exit", onExit)
  return sampler
}
