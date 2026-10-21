#!/usr/bin/env bun
import "./test-preload"
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { readFileSync } from "node:fs"
import os from "node:os"
import { join } from "node:path"

import * as Arguments from "./lib/arguments"
import { writeDiagnostic } from "./lib/diagnostic"
import {
  check,
  commitLimitMb,
  hostCommitPct,
  memoryHeadroom,
  topConsumers,
  type MemoryHeadroom,
} from "./lib/heavy-guard"
import { sweepStrayServers } from "./lib/stray-servers"
import * as LedgerDrift from "./lib/ledger-drift"
import * as CommitPressure from "./lib/commit-pressure"
import * as CommitCap from "./lib/commit-cap"
import { boundedTestHeadroom } from "./lib/test-memory"
import * as MemWatch from "./lib/mem-watch"
import * as ChildExit from "./lib/child-exit"
import * as MemoryPlan from "./lib/memory-plan"
import * as PeakSampler from "./lib/peak-sampler"
import * as PeakSeries from "./lib/peak-series"
import * as RunSchedule from "./lib/run-schedule"
import { readFailingNames, readSkipCount, readTestCount } from "./lib/test-output"
import { failureExcerpt } from "./lib/failure-excerpt"
import { isUpstreamWatcherCrash } from "./lib/upstream-crash"
import { typecheckUnits } from "./lib/typecheck-units"
import {
  guardTests,
  mergeShards,
  novaclawSubUnits,
  PACKAGES,
  PROMOTED_NOVACLAW_SUBDIRS,
  PROMOTED_NOVACLAW_TEST_FILES,
  selectUnits,
  withGuards,
  type Pkg,
} from "./lib/run-units"

const enforceTestMemory = (label: string, ownWorkInFlight = false) => {
  const verdict = check(process.argv, {
    allowOverride: false,
    requireMeasurement: true,
    minimumFreeBytes: MemoryPlan.MIN_VIABLE_BYTES,
    ownWorkInFlight,
  })
  if (verdict.ok) return
  abort(2, `\n\x1b[31mRefusing to start ${label}: ${verdict.reason}.\x1b[0m\n${verdict.detail ?? ""}\n\n`)
}

const liveChildren = new Set<ChildProcess>()
let stopSampler: () => void = () => {}

const ARGUMENTS = process.argv.slice(2)
if (Arguments.isHelp(ARGUMENTS)) {
  console.log(Arguments.USAGE)
  process.exit(0)
}
const unrecognizedArguments = Arguments.unrecognizedArguments(ARGUMENTS)
if (unrecognizedArguments.length > 0) abort(2, Arguments.refusal(unrecognizedArguments))

sweepStrayServers({ reason: "the test suite" })

enforceTestMemory("the test suite")

const FULL = Arguments.isFull(ARGUMENTS)
if (FULL) {
  console.log("")
  console.log("  --full is the RELEASE tier (16-25 min). Off the development loop by owner directive:")
  console.log("  run it to cut a release, or for a failure you cannot explain from the diff.")
  console.log("  Otherwise `--only=<unit>` plus `--only=typecheck` is what a commit or a push needs.")
  console.log("")
}
const ONLY = Arguments.only(ARGUMENTS)

const PER_TEST_TIMEOUT_MS = 15_000
const PACKAGE_WALLCLOCK_MS = 150_000
const CAPTURE_MAX_BYTES = 64 * 1024 * 1024
const IMPLAUSIBLE_PEAK_MB = MemoryPlan.IMPLAUSIBLE_PEAK_MB

type PeakStatus = PeakSeries.PeakStatus

type Kind = "test" | "typecheck"

type Job = {
  readonly name: string
  readonly kind: Kind
  readonly dir: string
  readonly argv: string[]
  readonly wallclockMs: number
  readonly memCapMb?: number
  readonly order: number
}

type Result = {
  name: string
  kind: Kind
  order: number
  ok: boolean
  ms: number
  note: string
  skipped: number | undefined
  testCount: number | undefined
  failing: string[]
  peakMb?: number
  peakStatus?: PeakStatus
  sampledMb?: number
  workingSetMb?: number
  foreignMb?: number
  ownTicks?: number
  ticks?: number
  shards?: number
}
const results: Result[] = []

function reapOrphans(pid: number | undefined, label: string) {
  if (pid === undefined) return
  const survivors: number[] = []
  const command = new Map<number, string>()
  if (process.platform === "win32") {
    const probe = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | ForEach-Object { ` +
          `$_.ProcessId.ToString() + '|' + $_.CommandLine }`,
      ],
      { encoding: "utf8", timeout: 20_000 },
    )
    for (const line of (probe.stdout ?? "").split(/\r?\n/)) {
      const [head, ...rest] = line.trim().split("|")
      const child = Number(head)
      if (!Number.isFinite(child) || child <= 0) continue
      survivors.push(child)
      if (rest.length) command.set(child, rest.join("|"))
    }
  } else {
    const probe = spawnSync("pgrep", ["-P", String(pid), "-a"], { encoding: "utf8", timeout: 20_000 })
    for (const line of (probe.stdout ?? "").split("\n")) {
      const [head, ...rest] = line.trim().split(" ")
      const child = Number(head)
      if (!Number.isFinite(child) || child <= 0) continue
      survivors.push(child)
      if (rest.length) command.set(child, rest.join(" "))
    }
  }
  if (!survivors.length) return
  for (const child of survivors) {
    if (process.platform === "win32")
      spawnSync("taskkill", ["/T", "/F", "/PID", String(child)], { stdio: "ignore", timeout: 20_000 })
    else {
      try {
        process.kill(-child, "SIGKILL")
      } catch {
        try {
          process.kill(child, "SIGKILL")
        } catch {
          /* already gone */
        }
      }
    }
  }
  const describe = (child: number) => {
    const line = command.get(child)
    if (!line) return String(child)
    return `${child} (${line.length > 160 ? `${line.slice(0, 160)}…` : line})`
  }
  process.stderr.write(
    `  \x1b[33mreaped ${survivors.length} orphaned child process(es) left by the ${label} kill:\x1b[0m\n` +
      survivors.map((child) => `    \x1b[33m${describe(child)}\x1b[0m\n`).join(""),
  )
}

function readPeaks(): {
  commit: MemoryPlan.PeakProfile
  resident: MemoryPlan.PeakProfile
  deliberatelyAbsent: ReadonlySet<string>
  hostCommitWarnPct: Record<string, number>
} {
  try {
    const parsed = JSON.parse(readFileSync(join(import.meta.dir, "test-baseline.json"), "utf8")) as {
      peaks?: Record<string, number>
      workingSets?: Record<string, number>
      peaksDeliberatelyAbsent?: string[]
      hostCommitWarnPct?: Record<string, number>
    }
    const valid = (values: Record<string, number> | undefined) =>
      Object.fromEntries(Object.entries(values ?? {}).filter(([, mb]) => Number.isFinite(mb) && mb > 0))
    return {
      commit: valid(parsed.peaks),
      resident: valid(parsed.workingSets),
      deliberatelyAbsent: new Set(parsed.peaksDeliberatelyAbsent ?? []),
      hostCommitWarnPct: valid(parsed.hostCommitWarnPct),
    }
  } catch {
    return { commit: {}, resident: {}, deliberatelyAbsent: new Set(), hostCommitWarnPct: {} }
  }
}
const peakProfiles = readPeaks()

let composedUnits: Pkg[] | undefined
const runUnits = () => {
  const repoRoot = join(import.meta.dir, "..")
  return (composedUnits ??= withGuards(PACKAGES, guardTests(repoRoot), repoRoot))
}
const allUnitNames = () => runUnits().map((p) => p.name)

function demandOf(name: string, kind: Kind): MemoryPlan.Demand {
  return kind === "typecheck"
    ? { commitPeakMb: 4096, residentPeakMb: 4096 }
    : MemoryPlan.demandFor(peakProfiles.commit, peakProfiles.resident, name)
}

function headroomOrRefuse(name: string, kind: Kind): MemoryHeadroom {
  const headroom = memoryHeadroom()
  if (headroom !== undefined) return boundedTestHeadroom(headroom)
  abort(
    2,
    `\n\x1b[31mRefusing to start ${kind} unit ${name}: host memory could not be measured.\x1b[0m\n` +
      `Neither free RAM nor Windows commit charge could be read, so the harness would only be\n` +
      `guessing that this unit fits.\n\n`,
  )
}

function planSolo(name: string, kind: Kind, headroom: MemoryHeadroom): MemoryPlan.Plan {
  const demand = demandOf(name, kind)
  const plan = MemoryPlan.planFor(demand, headroom)
  if (plan.mode !== "refuse") return plan

  const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`
  const fits = MemoryPlan.unitsThatFit(peakProfiles.commit, peakProfiles.resident, allUnitNames(), headroom)
  const consumers = topConsumers()
  abort(
    2,
    `\n\x1b[31mRefusing to start ${kind} unit ${name}: the machine cannot fit it, even split.\x1b[0m\n` +
      `  commit  ${gb(plan.commitRequiredBytes)} needed / ${gb(headroom.commitBytes)} available` +
      `  (peak ${demand.commitPeakMb} MB)\n` +
      `  resident ${gb(plan.residentRequiredBytes)} needed / ${gb(headroom.residentBytes)} available` +
      `  (peak ${demand.residentPeakMb} MB)\n` +
      `  sharded ${gb(MemoryPlan.MIN_VIABLE_BYTES)}  (one shard's floor — peak is nearly flat in file count,` +
      ` so splitting harder does not help)\n` +
      (consumers.length ? `  holding it: ${consumers.join(", ")}\n` : "") +
      (fits.length
        ? `  still fits right now: bun run test --only=${fits[0]}${fits.length > 1 ? `  (+${fits.length - 1} more)` : ""}\n`
        : "") +
      `\n`,
  )
}

const sampler = PeakSampler.start()
stopSampler = sampler.stop

const RUN_STAMP = new Date().toISOString()

function abort(code: number, diagnostic: string): never {
  writeDiagnostic(diagnostic)
  for (const child of liveChildren) {
    killTree(child)
    reapOrphans(child.pid, "shutdown")
  }
  stopSampler()
  process.exit(code)
}

function killTree(child: ChildProcess) {
  if (child.pid === undefined) return
  if (process.platform === "win32")
    spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", timeout: 20_000 })
  else
    try {
      child.kill("SIGKILL")
    } catch {
      /* already gone */
    }
}

const KILL_DEADLINE_MS = 10_000

const MEM_WATCH_INTERVAL_MS = 5_000

export interface MemKill {
  readonly capMb: number
  readonly profileMb: number
  readonly forced: boolean
}

function collector(limit: number) {
  const chunks: Buffer[] = []
  let bytes = 0
  let truncated = false
  return {
    push: (chunk: Buffer) => {
      if (bytes >= limit) {
        truncated = true
        return
      }
      chunks.push(chunk)
      bytes += chunk.length
    },
    get truncated() {
      return truncated
    },
    text: () =>
      Buffer.concat(chunks).toString("utf8") +
      (truncated ? `\n  (output truncated at ${limit / 1024 / 1024} MB — the child was NOT killed)\n` : ""),
  }
}

async function spawnOnce(
  name: string,
  kind: Kind,
  dir: string,
  argv: string[],
  wallclockMs: number,
  memKill?: MemKill,
) {
  const start = Date.now()
  const out = collector(CAPTURE_MAX_BYTES)
  const err = collector(CAPTURE_MAX_BYTES)
  let timedOut = false
  let spawnErrno: string | undefined
  const child = spawn(process.execPath, argv, { cwd: dir, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
  liveChildren.add(child)
  child.stdout?.on("data", out.push)
  child.stderr?.on("data", err.push)
  const watch =
    kind === "test" && memKill !== undefined
      ? MemWatch.watchMemoryKill({
          sample: () => sampler.window(start, Date.now()).treeMb,
          capMb: memKill.capMb,
          onBreach: () => killTree(child),
          sleepMs: (ms) => Bun.sleep(ms),
          intervalMs: MEM_WATCH_INTERVAL_MS,
        })
      : undefined
  let abandon: (outcome: ChildExit.ChildOutcome) => void = () => {}
  const abandoned = new Promise<ChildExit.ChildOutcome>((resolve) => {
    abandon = resolve
  })
  const timer = setTimeout(() => {
    timedOut = true
    killTree(child)
    setTimeout(() => abandon({ status: null, drained: false }), KILL_DEADLINE_MS).unref?.()
  }, wallclockMs)
  const exit = await Promise.race([ChildExit.awaitChildExit(child), abandoned])
  clearTimeout(timer)
  watch?.settle()
  liveChildren.delete(child)
  const status = exit.status
  spawnErrno = exit.errno

  const ms = Date.now() - start
  const stdoutText = out.text()
  const captured = kind === "test" ? err.text() : `${stdoutText}${err.text()}`
  const errno = spawnErrno
  const ok = !timedOut && errno === undefined && status === 0

  const memoryKillPeak = watch?.peakMb
  const memoryKilled = memoryKillPeak !== undefined && status !== 0

  if (!ok) reapOrphans(child.pid, timedOut ? "wall-clock" : `exit ${status}`)

  const printed = kind === "test" ? `${stdoutText}${captured}` : captured
  process.stderr.write(
    `\n${ok ? "\x1b[2m" : "\x1b[31m"}── ${name} · ${(ms / 1000).toFixed(1)}s · ${ok ? "output" : "FAILED"} ──\x1b[0m\n`,
  )
  if (printed) process.stderr.write(printed.endsWith("\n") ? printed : `${printed}\n`)
  else if (!ok)
    process.stderr.write(
      `  (nothing was captured — bun BLOCK-BUFFERS redirected output, so a child killed mid-run usually\n` +
        `   flushes nothing. Silence here is a property of the kill, not evidence the child was quiet.)\n`,
    )

  const sample: PeakSampler.Sample = kind === "test" ? sampler.window(start, Date.now()) : { ticks: 0, ownTicks: 0 }

  let note = ""
  const pressure = CommitPressure.pressureLine(
    sample.hostCommitPct,
    peakProfiles.hostCommitWarnPct[name] ?? CommitPressure.HOST_COMMIT_WARN_PCT,
  )
  if (pressure) note = pressure.text
  if (timedOut) {
    const pressure =
      sample.hostCommitPct !== undefined && sample.hostCommitPct >= 90
        ? ` — host commit peaked ${sample.hostCommitPct}%, so this is likely PAGING rather than a slow unit`
        : sample.hostCommitPct !== undefined
          ? ` — host commit peaked only ${sample.hostCommitPct}%, so the kill was NOT paging (a slow unit looks the same as a hung one from here: re-run it alone and watch its CPU — moving means slow)`
          : ""
    note = `WALL-CLOCK KILL at ${wallclockMs / 1000}s${pressure} (a SIGKILLed bun child often flushes no stderr)`
  } else if (errno) {
    note = `could not run bun: ${errno}`
  } else if (memoryKilled && memKill !== undefined) {
    note =
      `MEMORY KILL at ${memoryKillPeak} MB ` +
      (memKill.forced
        ? `(forced cap ${memKill.capMb} MB; profile ${memKill.profileMb} MB unused)`
        : `(cap ${memKill.capMb} MB = 2× profile ${memKill.profileMb} MB)`) +
      ` — tree-killed like a wall-clock kill (a SIGKILLed bun child often flushes no stderr)`
  } else if (!ok) {
    const excerpt = failureExcerpt(captured)
    note = `exit ${status}${excerpt ? ` · ${excerpt}` : ""}`
  }
  if (out.truncated || err.truncated)
    note = [note, `output truncated at ${CAPTURE_MAX_BYTES / 1024 / 1024} MB (the child ran to completion)`]
      .filter(Boolean)
      .join(" · ")
  if (!exit.drained)
    note = [note, `a leaked child held the pipes open — this output may be INCOMPLETE`].filter(Boolean).join(" · ")

  const peakStatus: PeakStatus =
    memoryKilled
      ? "capped"
      : sample.treeMb === undefined
        ? "unsampled"
        : sample.treeMb > IMPLAUSIBLE_PEAK_MB
          ? "discarded"
          : "measured"
  return {
    ok,
    ms,
    note,
    captured,
    upstreamCrash: kind === "test" && !ok && !timedOut && isUpstreamWatcherCrash(status, captured),
    peakStatus,
    ownTicks: sample.ownTicks,
    ticks: sample.ticks,
    ...(sample.treeMb !== undefined ? { sampledMb: sample.treeMb } : {}),
    ...(sample.workingSetMb !== undefined ? { workingSetMb: sample.workingSetMb } : {}),
    ...(sample.foreignMb !== undefined ? { foreignMb: sample.foreignMb } : {}),
    ...(sample.hostCommitPct !== undefined ? { hostCommitPct: sample.hostCommitPct } : {}),
    ...(peakStatus === "measured" ? { peakMb: sample.treeMb } : {}),
  }
}

async function spawnWithUpstreamRetry(
  name: string,
  kind: Kind,
  dir: string,
  argv: string[],
  wallclockMs: number,
  memKill?: MemKill,
) {
  const first = await spawnOnce(name, kind, dir, argv, wallclockMs, memKill)
  if (!first.upstreamCrash) return first
  process.stderr.write(
    `\n\x1b[33m── ${name}: upstream Bun watcher segfault (exit 3, watcher.node, no failing assertions)\n` +
      `   — this is not your change; retrying ONCE. See todo.md's header.\x1b[0m\n`,
  )
  const second = await spawnOnce(name, kind, dir, argv, wallclockMs, memKill)
  return {
    ...second,
    note: second.ok
      ? `passed on retry after an upstream watcher segfault`
      : `${second.note} · (also crashed on the first attempt)`,
  }
}

const COMMIT_FLOOR_PCT = CommitPressure.COMMIT_FLOOR_PCT
const COMMIT_FLOOR_WAIT_MS = 60_000

function readCommitPct(): number | undefined {
  const forced = Number(process.env.NOVACLAW_TEST_FORCE_COMMIT_PCT)
  return Number.isFinite(forced) && forced > 0 ? forced : hostCommitPct()
}

async function waitForCommitFloor(name: string, kind: Kind) {
  const read = readCommitPct
  const first = read()
  if (first === undefined || first < COMMIT_FLOOR_PCT) return
  const deadline = Date.now() + COMMIT_FLOOR_WAIT_MS
  process.stderr.write(
    `\n\x1b[33mhost commit ${first}% is at or above the ${COMMIT_FLOOR_PCT}% FLOOR — holding ${kind} unit ${name}\x1b[0m\n` +
      `  Waiting up to ${COMMIT_FLOOR_WAIT_MS / 1000}s for the previous unit's memory to be reclaimed.\n` +
      topConsumers()
        .map((line) => `  ${line}\n`)
        .join(""),
  )
  while (Date.now() < deadline) {
    await Bun.sleep(2_000)
    const now = read()
    if (now === undefined || now < COMMIT_FLOOR_PCT) {
      process.stderr.write(`  host commit fell to ${now ?? "unknown"}% — starting ${name}\n`)
      return
    }
  }
  process.stderr.write(
    `  \x1b[33mstill at or above the floor after ${COMMIT_FLOOR_WAIT_MS / 1000}s — starting ${name} anyway; ` +
      `treat its timings and peak as measured under PRESSURE\x1b[0m\n`,
  )
}

async function run(job: Job, sharded: number | undefined, overlapped: () => boolean) {
  const { name, kind, dir, argv, wallclockMs } = job
  const profileMb = peakProfiles.commit[name]
  const forcedCap = Number(process.env.NOVACLAW_TEST_FORCE_MEM_CAP_MB)
  const forcedValid = Number.isFinite(forcedCap) && forcedCap > 0
  const memKill =
    kind === "test"
      ? {
          capMb: CommitCap.unitCapMb({
            profilePeakMb: profileMb,
            commitLimitMb: commitLimitMb(),
            requestedCapMb: forcedValid ? Math.min(forcedCap, job.memCapMb ?? Infinity) : job.memCapMb,
          }),
          profileMb: profileMb ?? 0,
          forced: forcedValid,
        }
      : undefined
  const runs: Awaited<ReturnType<typeof spawnWithUpstreamRetry>>[] = []
  if (sharded)
    for (let i = 0; i < sharded; i++)
      runs.push(
        await spawnWithUpstreamRetry(
          `${name} shard ${i + 1}/${sharded}`,
          kind,
          dir,
          [...argv, `--shard=${i + 1}/${sharded}`],
          wallclockMs,
          memKill,
        ),
      )
  else runs.push(await spawnWithUpstreamRetry(name, kind, dir, argv, wallclockMs, memKill))

  const captured = runs.map((r) => r.captured).join("\n")
  const complete = runs.every((r) => r.ok)
  const perShardSkips = kind === "test" ? runs.map((r) => readSkipCount(r.captured)) : []
  const perShardCounts = kind === "test" ? runs.map((r) => readTestCount(r.captured)) : []
  const skipped =
    kind !== "test" || !complete || perShardSkips.some((s) => s === undefined)
      ? undefined
      : perShardSkips.reduce<number>((a, s) => a + (s ?? 0), 0)
  const testCount =
    kind !== "test" || !complete || perShardCounts.some((count) => count === undefined)
      ? undefined
      : perShardCounts.reduce<number>((a, count) => a + (count ?? 0), 0)
  const peaks = runs.map((r) => r.peakMb).filter((mb): mb is number => mb !== undefined)
  const sampled = runs.map((r) => r.sampledMb).filter((mb): mb is number => mb !== undefined)
  const foreign = runs.map((r) => r.foreignMb).filter((mb): mb is number => mb !== undefined)
  const workingSets = runs.map((r) => r.workingSetMb).filter((mb): mb is number => mb !== undefined)
  const hostCommits = runs.map((r) => r.hostCommitPct).filter((p): p is number => p !== undefined)
  const ownTicks = runs.reduce((a, r) => a + (r.ownTicks ?? 0), 0)
  const ticks = runs.reduce((a, r) => a + (r.ticks ?? 0), 0)
  const peakStatus: PeakStatus = PeakSeries.classifyPeak(
    ownTicks,
    peaks.length > 0,
    runs.some((r) => r.peakStatus === "discarded"),
    overlapped(),
    sharded,
    runs.some((r) => r.peakStatus === "capped"),
  )

  results.push({
    name,
    kind,
    order: job.order,
    ok: runs.every((r) => r.ok),
    ms: runs.reduce((a, r) => a + r.ms, 0),
    note: runs
      .map((r) => r.note)
      .filter(Boolean)
      .join(" · "),
    skipped,
    testCount,
    failing: kind === "test" ? [...new Set(runs.flatMap((r) => readFailingNames(r.captured)))] : [],
    ...(peakStatus === "measured" && peaks.length ? { peakMb: Math.max(...peaks) } : {}),
    ...(kind === "test" ? { peakStatus, ownTicks, ticks } : {}),
    ...(sampled.length ? { sampledMb: Math.max(...sampled) } : {}),
    ...(workingSets.length ? { workingSetMb: Math.max(...workingSets) } : {}),
    ...(foreign.length ? { foreignMb: Math.max(...foreign) } : {}),
    ...(hostCommits.length ? { hostCommitPct: Math.max(...hostCommits) } : {}),
    ...(sharded ? { shards: sharded } : {}),
  })
}

const promotedSubdirs = new Set<string>(PROMOTED_NOVACLAW_SUBDIRS)
const promotedTestFiles = new Set<string>(PROMOTED_NOVACLAW_TEST_FILES)

const REPO_ROOT = join(import.meta.dir, "..")
const WALL_START = Date.now()

async function runSolo(job: Job) {
  enforceTestMemory(`${job.kind} unit ${job.name}`)
  await waitForCommitFloor(job.name, job.kind)
  const plan = planSolo(job.name, job.kind, headroomOrRefuse(job.name, job.kind))
  const sharded = plan.mode === "sharded" && job.kind === "test" ? plan.shards : undefined
  process.stdout.write(
    `\n\x1b[1m▶ ${job.name}\x1b[0m${sharded ? `  \x1b[33m(low memory: split into ${sharded} shards — DEGRADED)\x1b[0m` : ""}\n`,
  )
  await run(job, sharded, () => false)
}

let jobIndex = 0
const nextJob = (
  name: string,
  kind: Kind,
  dir: string,
  argv: string[],
  wallclockMs: number,
  memCapMb?: number,
): Job => ({
  name,
  kind,
  dir,
  argv,
  wallclockMs,
  memCapMb,
  order: jobIndex++,
})

let matchedByName = 0
for (const unit of typecheckUnits(REPO_ROOT)) {
  if (ONLY && !unit.name.includes(ONLY)) continue
  matchedByName++
  await runSolo(nextJob(unit.name, "typecheck", unit.dir, ["run", "typecheck"], PACKAGE_WALLCLOCK_MS))
}

const testJobs: Job[] = []
const selection = selectUnits(runUnits(), { only: ONLY, full: FULL })
matchedByName += selection.named
for (const pkg of selection.selected) {
  const wallclock = pkg.wallclockMs ?? PACKAGE_WALLCLOCK_MS
  const perTest = pkg.timeoutMs ?? PER_TEST_TIMEOUT_MS
  const excluded = pkg.perSubdir ? [] : (pkg.exclude ?? []).map((file) => `--path-ignore-patterns=${file}`)
  const argv = (args: string[]) => ["test", ...args, ...excluded, `--timeout=${perTest}`]
  if (pkg.perSubdir)
    for (const sub of novaclawSubUnits(pkg.dir, promotedSubdirs, new Set([...promotedTestFiles, ...(pkg.exclude ?? [])])))
      testJobs.push(
        nextJob(
          `${pkg.name} ${sub.unit}`,
          "test",
          pkg.dir,
          argv(sub.args),
          pkg.subdirWallclockMs?.[sub.unit] ?? wallclock,
          pkg.memCapMb,
        ),
      )
  else testJobs.push(nextJob(pkg.name, "test", pkg.dir, argv(pkg.args), wallclock, pkg.memCapMb))
}

const CONCURRENCY = RunSchedule.concurrencyCap(os.cpus().length, process.env.NOVACLAW_TEST_CONCURRENCY)
const seriesHistory = (() => {
  try {
    return readFileSync(PeakSeries.seriesPath(REPO_ROOT), "utf8")
  } catch {
    return ""
  }
})()
const queue = RunSchedule.orderByCost(testJobs, (job) => job.name, RunSchedule.observedCosts(seriesHistory))

type Live = {
  readonly job: Job
  readonly reservation: RunSchedule.Reservation
  overlapped: boolean
  settled: Promise<void>
}
const inFlight = new Map<string, Live>()
let budget: MemoryHeadroom | undefined
let peakConcurrency = 0

function markOverlap() {
  peakConcurrency = Math.max(peakConcurrency, inFlight.size)
  if (inFlight.size < 2) return
  for (const live of inFlight.values()) live.overlapped = true
}

const reservationFor = (job: Job): RunSchedule.Reservation => {
  const demand = demandOf(job.name, job.kind)
  return {
    unit: job.name,
    commitBytes: MemoryPlan.reservedBytes(demand.commitPeakMb),
    residentBytes: MemoryPlan.reservedBytes(demand.residentPeakMb),
    profiled: peakProfiles.commit[job.name] !== undefined && peakProfiles.resident[job.name] !== undefined,
  }
}

function start(job: Job, reservation: RunSchedule.Reservation, sharded: number | undefined) {
  const live: Live = { job, reservation, overlapped: false, settled: Promise.resolve() }
  live.settled = run(job, sharded, () => live.overlapped)
    .catch((error: unknown) => {
      process.stderr.write(`\n\x1b[31m${job.name}: the runner itself threw — ${String(error)}\x1b[0m\n`)
      results.push({
        name: job.name,
        kind: job.kind,
        order: job.order,
        ok: false,
        ms: 0,
        note: `the runner threw: ${String(error)}`,
        skipped: undefined,
        testCount: undefined,
        failing: [],
      })
    })
    .finally(() => {
      inFlight.delete(job.name)
    })
  inFlight.set(job.name, live)
  markOverlap()
  process.stdout.write(
    `\n\x1b[1m▶ ${job.name}\x1b[0m` +
      (sharded ? `  \x1b[33m(low memory: split into ${sharded} shards — DEGRADED)\x1b[0m` : "") +
      `  \x1b[2m(${inFlight.size} in flight)\x1b[0m\n`,
  )
}

async function admitNext(): Promise<boolean> {
  const job = queue[0]
  if (job === undefined) return false

  if (inFlight.size === 0) {
    queue.shift()
    enforceTestMemory(`${job.kind} unit ${job.name}`)
    await waitForCommitFloor(job.name, job.kind)
    const headroom = headroomOrRefuse(job.name, job.kind)
    budget = RunSchedule.poolBudget(headroom, MemoryPlan.SLACK_BYTES)
    const plan = planSolo(job.name, job.kind, headroom)
    start(job, reservationFor(job), plan.mode === "sharded" ? plan.shards : undefined)
    return true
  }

  if (budget === undefined) return false
  const candidate = reservationFor(job)
  const verdict = RunSchedule.admits(
    budget,
    [...inFlight.values()].map((live) => live.reservation),
    candidate,
    CONCURRENCY,
  )
  if (!verdict.admit) return false

  const pct = readCommitPct()
  if (pct !== undefined && pct >= COMMIT_FLOOR_PCT) {
    process.stdout.write(
      `  \x1b[33mhost commit ${pct}% is at or above the ${COMMIT_FLOOR_PCT}% FLOOR — holding ${job.name} ` +
        `until a unit finishes\x1b[0m\n`,
    )
    return false
  }
  enforceTestMemory(`${job.kind} unit ${job.name}`, true)

  queue.shift()
  start(job, candidate, undefined)
  return true
}

if (queue.length > 0) {
  process.stdout.write(
    `\n\x1b[1m── phase 2: ${queue.length} test unit(s), up to ${CONCURRENCY} at a time ──\x1b[0m\n` +
      `  \x1b[2mlongest-first from tmp/peak-series.jsonl: ${queue.map((job) => job.name).join(", ")}\x1b[0m\n`,
  )
}

while (queue.length > 0 || inFlight.size > 0) {
  while (await admitNext()) {
    /* keep admitting while there is room */
  }
  if (inFlight.size === 0) {
    abort(2, `\n\x1b[31mthe scheduler admitted nothing and holds nothing — ${queue.length} left\x1b[0m\n`)
  }
  await Promise.race([...inFlight.values()].map((live) => live.settled))
}

sampler.stop()

enforceTestMemory("the host after the suite")

const WALL_MS = Date.now() - WALL_START
const totalMs = results.reduce((a, r) => a + r.ms, 0)
results.sort((a, b) => a.order - b.order)

type Baseline = {
  note?: string
  reasons?: Record<string, string>
  units?: Record<string, number>
  counts?: Record<string, number>
  failing?: Record<string, string[]>
  peaks?: Record<string, number>
}
const BASELINE_PATH = join(import.meta.dir, "test-baseline.json")

function readBaseline(): {
  units: Record<string, number>
  counts: Record<string, number>
  failing: Record<string, string[]>
  seeded: boolean
  broken?: string
} {
  let raw: string
  try {
    raw = readFileSync(BASELINE_PATH, "utf8")
  } catch {
    return { units: {}, counts: {}, failing: {}, seeded: false }
  }
  try {
    const parsed = JSON.parse(raw) as Baseline
    const units = parsed.units ?? {}
    const counts = parsed.counts ?? {}
    return { units, counts, failing: parsed.failing ?? {}, seeded: Object.keys(units).length > 0 }
  } catch (error) {
    return {
      units: {},
      counts: {},
      failing: {},
      seeded: false,
      broken: error instanceof Error ? error.message : String(error),
    }
  }
}

const baseline = readBaseline()

const expectedFailures = new Map(Object.entries(baseline.failing).map(([unit, names]) => [unit, [...names].sort()]))
const ledgerMatches = (pinned: string[], failing: string[]) => LedgerDrift.clean(LedgerDrift.compute(pinned, failing))

const pinnedOk: Result[] = []
const failed: Result[] = []
for (const r of results) {
  if (r.ok) continue
  const pinned = expectedFailures.get(r.name)
  if (pinned && r.failing.length > 0 && ledgerMatches(pinned, r.failing)) pinnedOk.push(r)
  else failed.push(r)
}
const isPinned = (r: Result) => pinnedOk.includes(r)

process.stdout.write(`\n\x1b[1m── summary ──\x1b[0m\n`)
for (const r of results) {
  const tag = r.ok
    ? r.shards
      ? "\x1b[33mPASS*\x1b[0m"
      : "\x1b[32mPASS\x1b[0m"
    : isPinned(r)
      ? "\x1b[33mPINN\x1b[0m"
      : r.shards
        ? "\x1b[31mFAIL*\x1b[0m"
        : "\x1b[31mFAIL\x1b[0m"
  const degraded = r.shards
    ? r.ok
      ? `sharded ×${r.shards} (DEGRADED — composition differs from a whole run)`
      : `sharded ×${r.shards} — FAILURE UNCONFIRMED: a sharded pass can wedge where the whole unit does not, so re-run it whole (\`bun run test --only=${r.name}\`) before believing it`
    : ""
  const failures = r.failing.length ? `failing: ${r.failing.join("; ")}` : ""
  const note = isPinned(r)
    ? `${r.failing.length} pinned failure(s) — see ${BASELINE_PATH}`
    : [failures, r.note].filter(Boolean).join(" · ")
  process.stdout.write(
    `  ${tag}${r.shards ? "" : " "} ${r.name.padEnd(30)} ${(r.ms / 1000).toFixed(1)}s  ${[degraded, note].filter(Boolean).join("  ·  ")}\n`,
  )
}

const measured = results.filter((r) => r.peakMb !== undefined)
if (measured.length) {
  process.stdout.write(`\n\x1b[1m── peak memory (MB) ──\x1b[0m\n`)
  const excluded = Math.max(0, ...results.map((r) => r.foreignMb ?? 0))
  process.stdout.write(
    `  \x1b[2mown processes only — every \`bun\` born before a unit started is excluded from it` +
      `${excluded > 0 ? ` (peak excluded this run: ${excluded} MB, normally the \`bun run test\` shim)` : ""}\x1b[0m\n`,
  )
  for (const r of measured) {
    const was = peakProfiles.commit[r.name]
    const bound = r.ownTicks !== undefined && r.ownTicks > 0 && r.ownTicks < 3
    const drift =
      was === undefined
        ?
          bound || peakProfiles.deliberatelyAbsent.has(r.name)
          ? '  \x1b[2m(absent from "peaks" — do NOT paste a bound in; see peaksUnsampledNote)\x1b[0m'
          : '  (not in profile — copy it into test-baseline.json\'s "peaks")'
        : MemoryPlan.peakRegressed(was, r.peakMb ?? 0)
          ? `  \x1b[33m<- profile says ${was}; that is a real jump, look at it\x1b[0m`
          : ""
    const thin = bound
      ? `  \x1b[2m(${r.ownTicks} sample${r.ownTicks === 1 ? "" : "s"} — a lower bound, not a peak)\x1b[0m`
      : ""
    const resident = r.workingSetMb === undefined ? "" : `  resident ${r.workingSetMb} MB`
    process.stdout.write(`  ${r.name.padEnd(30)} ${String(r.peakMb).padStart(5)}${resident}${drift}${thin}\n`)
  }
}

const unmeasured = results.filter((r) => r.kind === "test" && (r.peakStatus ?? "unsampled") !== "measured")
if (unmeasured.length) {
  process.stdout.write(`\n\x1b[1m── peak NOT recorded ──\x1b[0m\n`)
  for (const r of unmeasured)
    process.stdout.write(
      r.peakStatus === "capped"
        ? `  ${r.name.padEnd(30)} \x1b[33mCAPPED\x1b[0m  tree-killed at ${r.sampledMb ?? "?"} MB over its commit cap —\n` +
            `  ${" ".repeat(30)} see its MEMORY KILL note above for the cap arithmetic. The peak is\n` +
            `  ${" ".repeat(30)} withheld, so it can neither fail the ratchet nor be promoted into "peaks".\n`
        :
          r.peakStatus === "concurrent"
          ? `  ${r.name.padEnd(30)} \x1b[33mCONCURRENT\x1b[0m  ${r.sampledMb ?? "?"} MB sampled across the POOL, not this unit —\n` +
            `  ${" ".repeat(30)} another run unit was in flight, and birth-time attribution cannot separate\n` +
            `  ${" ".repeat(30)} them. Re-measure a unit with \`--only=${r.name.split(" ")[0]}\` or\n` +
            `  ${" ".repeat(30)} NOVACLAW_TEST_CONCURRENCY=1 before touching its "peaks" entry.\n`
          :
            r.peakStatus === "sharded"
            ? `  ${r.name.padEnd(30)} \x1b[33mSHARDED\x1b[0m  ${r.sampledMb ?? "?"} MB sampled across ${r.shards} sequential shards,\n` +
              `  ${" ".repeat(30)} which reads HIGH — the previous shard's memory is not yet reclaimed inside\n` +
              `  ${" ".repeat(30)} the next shard's window. The peak is withheld, so it can neither fail the\n` +
              `  ${" ".repeat(30)} ratchet nor be promoted into "peaks". Re-measure whole on a quiet box.\n`
            : r.peakStatus === "discarded"
              ? `  ${r.name.padEnd(30)} \x1b[33mDISCARDED\x1b[0m  sampled ${r.sampledMb} MB, over the ` +
                `${IMPLAUSIBLE_PEAK_MB} MB ceiling` +
                `${peakProfiles.commit[r.name] === undefined ? "" : ` (profile ${peakProfiles.commit[r.name]})`}\n` +
                `  ${" ".repeat(30)} the sampler WORKED — this is a reading, not an absence, and it is now\n` +
                `  ${" ".repeat(30)} attributed: only processes this unit itself created are in it.\n`
              :
                (r.ownTicks ?? 0) > 0
                ? `  ${r.name.padEnd(30)} \x1b[33mUNSAMPLED\x1b[0m  sampled ${r.sampledMb} MB across ${r.ownTicks} owning tick(s);\n` +
                  `  ${" ".repeat(30)} fewer than ${PeakSeries.MIN_RECORDED_OWN_TICKS} observations is a lower bound, not a peak, so the number was withheld.\n`
                : (r.ticks ?? 0) > 0
                  ? `  ${r.name.padEnd(30)} \x1b[33mUNSAMPLED\x1b[0m  ${r.ticks} tick(s) landed here and this unit owned\n` +
                    `  ${" ".repeat(30)} none of them — its process fit between two 200 ms heartbeats. The\n` +
                    `  ${" ".repeat(30)} instrument is fine; the unit is too short to measure this way.\n`
                  : `  ${r.name.padEnd(30)} \x1b[33mUNSAMPLED\x1b[0m  no timeline row landed in this unit's window at all\n`,
    )
}

const seriesRows = PeakSeries.buildRows(RUN_STAMP, PeakSeries.scopeLabel(FULL, ONLY), results, peakProfiles.commit)
const series = PeakSeries.append(PeakSeries.seriesPath(REPO_ROOT), seriesRows)
if (series.ok && series.rows > 0)
  process.stdout.write(`  peak series  +${series.rows} row(s) -> ${series.path}  (run ${RUN_STAMP})\n`)
else if (!series.ok)
  process.stdout.write(
    `  \x1b[33mpeak series NOT appended\x1b[0m (${series.path}): ${series.reason}\n` +
      `  The gate is unaffected — this is a log, and a log may never decide a run.\n`,
  )

const peakVerdicts = seriesRows
  .map((row) => ({ row, ...PeakSeries.regressionVerdict(row) }))
  .filter((entry) => entry.verdict !== "clean")
const peakRegressions = peakVerdicts.filter((entry) => entry.verdict === "regressed")
if (peakVerdicts.length) {
  process.stdout.write(`\n\x1b[1m── peak ratchet ──\x1b[0m\n`)
  for (const { row, verdict, reason } of peakVerdicts)
    process.stdout.write(
      verdict === "withheld"
        ? `  ${row.unit.padEnd(24)} \x1b[33mWITHHELD\x1b[0m  ${row.peakMb} MB vs profile ${row.profileMb} MB — ${reason},\n` +
            `  ${" ".repeat(24)} so this reads as the machine rather than the unit. Re-run quiet to judge it.\n`
        : `  ${row.unit.padEnd(24)} \x1b[31mREGRESSED\x1b[0m  ${row.peakMb} MB vs profile ${row.profileMb} MB (ratio ${row.ratio})\n` +
            `  ${" ".repeat(24)} host commit ${row.hostCommitPct ?? "?"}%, foreign ${row.foreignMb ?? "?"} MB, ${row.ownTicks ?? "?"} owning tick(s) — a CLEAN sample.\n` +
            `  ${" ".repeat(24)} Either the unit really got heavier, or its profile entry is stale.\n`,
    )
}

const testResults = results.filter((r) => r.kind === "test")
const ledgerRows = mergeShards(testResults)
const observed = ledgerRows.filter((r) => r.skipped !== undefined)
const unreadable = ledgerRows.filter((r) => r.skipped === undefined)
const totalSkipped = observed.reduce((a, r) => a + (r.skipped ?? 0), 0)

process.stdout.write(`\n\x1b[1m── skipped ──\x1b[0m\n`)
if (testResults.length && !observed.length) {
  const broken = testResults.filter((r) => !r.ok)
  process.stdout.write(
    broken.length > 0
      ? `  \x1b[33mNO RUN UNIT PRODUCED A READABLE BUN SUMMARY\x1b[0m — the ledger could not be built.\n` +
          `  ${broken.length} of ${testResults.length} unit(s) did not finish (${broken
            .map((r) => `${r.name}: ${r.note || "failed"}`)
            .join("; ")}) — that is the cause; the ledger is a symptom.\n`
      : `  \x1b[33mNO RUN UNIT PRODUCED A READABLE BUN SUMMARY\x1b[0m — the ledger could not be built.\n` +
          `  Every unit PASSED, so bun's reporter moved off stderr and readSkipCount() needs updating.\n`,
  )
} else if (!testResults.length) {
  process.stdout.write(`  (no test units ran — nothing to count)\n`)
} else {
  for (const unit of observed.filter((r) => (r.skipped ?? 0) > 0))
    process.stdout.write(`  ${unit.name.padEnd(30)} ${String(unit.skipped ?? 0).padStart(4)}\n`)
  process.stdout.write(`  ${"total".padEnd(30)} ${String(totalSkipped).padStart(4)}  (units not listed skipped 0)\n`)
  for (const r of unreadable)
    process.stdout.write(`  \x1b[33m${r.name.padEnd(30)}    ?  (no bun summary — crashed or killed)\x1b[0m\n`)
}

let skipDrift = false
if (baseline.broken) {
  skipDrift = true
  process.stdout.write(
    `\n  \x1b[31mBASELINE UNREADABLE\x1b[0m — script/test-baseline.json is not valid JSON: ${baseline.broken}\n`,
  )
} else if (!baseline.seeded) {
  process.stdout.write(
    `\n  \x1b[33mBASELINE NOT SEEDED\x1b[0m — script/test-baseline.json has no counts yet, so nothing was\n` +
      `  asserted and the exit code is unaffected. Copy the numbers above into its "units" map and commit\n` +
      `  them; after that, any change to a skip count fails the run.\n`,
  )
} else {
  const drift = observed
    .map((r) => ({ name: r.name, was: baseline.units[r.name], now: r.skipped ?? 0 }))
    .filter((d) => (d.was ?? 0) !== d.now)
  if (drift.length) {
    skipDrift = true
    process.stdout.write(
      `\n  \x1b[31mSKIP COUNTS CHANGED\x1b[0m — update script/test-baseline.json in the same commit:\n`,
    )
    for (const d of drift)
      process.stdout.write(
        `    ${d.name.padEnd(30)} ${d.was === undefined ? "not in baseline" : `baseline ${d.was}`}  ->  observed ${d.now}\n`,
      )
  }
}

const observedCounts = ledgerRows.filter((r) => r.testCount !== undefined)
const unreadableCounts = ledgerRows.filter((r) => r.testCount === undefined)
const countBaselineSeeded = Object.keys(baseline.counts).length > 0
let testCountDrift = false
process.stdout.write(`\n\x1b[1m── test counts ──\x1b[0m\n`)
for (const r of ledgerRows)
  process.stdout.write(`  ${r.name.padEnd(30)} ${r.testCount === undefined ? "?" : String(r.testCount).padStart(4)}\n`)
if (unreadableCounts.length)
  process.stdout.write(
    `  \x1b[33m${unreadableCounts.length} test unit(s) had no completed Bun count; their process output was incomplete.\x1b[0m\n`,
  )
if (!countBaselineSeeded) {
  process.stdout.write(
    `  \x1b[33mTEST-COUNT BASELINE NOT SEEDED\x1b[0m — copy the observed counts into the "counts" map in ${BASELINE_PATH};\n` +
      `  until then this new ratchet reports but does not affect the exit code.\n`,
  )
} else {
  const missing = observedCounts.filter((r) => baseline.counts[r.name] === undefined && (r.testCount ?? 0) > 0)
  const changed = observedCounts
    .filter((r) => baseline.counts[r.name] !== undefined)
    .filter((r) => baseline.counts[r.name] !== r.testCount)
  if (missing.length || changed.length || unreadableCounts.length) {
    testCountDrift = true
    process.stdout.write(
      `\n  \x1b[31mTEST COUNTS CHANGED OR UNREADABLE\x1b[0m — update the baseline only with an intentional test diff:\n`,
    )
    for (const r of missing)
      process.stdout.write(`    ${r.name.padEnd(30)} not in baseline  ->  observed ${r.testCount}\n`)
    for (const r of changed)
      process.stdout.write(
        `    ${r.name.padEnd(30)} baseline ${baseline.counts[r.name]}  ->  observed ${r.testCount}\n`,
      )
    for (const r of unreadableCounts)
      process.stdout.write(
        `    ${r.name.padEnd(30)} baseline ${baseline.counts[r.name] ?? "not recorded"}  ->  no completed count\n`,
      )
  }
}

let ledgerDrift = false
for (const [unit, pinned] of expectedFailures) {
  const result = results.find((r) => r.name === unit)
  if (!result) continue
  const drift = LedgerDrift.compute(pinned, result.failing)
  if (LedgerDrift.clean(drift)) continue
  ledgerDrift = true
  process.stdout.write(`\n  \x1b[31mEXPECTED-FAILURE DRIFT · ${unit}\x1b[0m\n`)
  for (const name of drift.fresh) process.stdout.write(`    \x1b[31m+ NEW FAILURE\x1b[0m   ${name}\n`)
  for (const name of drift.fixed)
    process.stdout.write(`    \x1b[32m- now passing\x1b[0m   ${name}   (remove it from ${BASELINE_PATH})\n`)
  for (const name of drift.repeated)
    process.stdout.write(`    \x1b[33m! reported twice\x1b[0m ${name}   (a shard ran it more than once)\n`)
}
if (pinnedOk.length) {
  process.stdout.write(`\n\x1b[33m── pinned failures (expected, filed) ──\x1b[0m\n`)
  for (const r of pinnedOk) process.stdout.write(`  ${r.name.padEnd(30)} ${r.failing.length} known failure(s)\n`)
}

const typecheckResults = results.filter((r) => r.kind === "typecheck")
const greenOf = (rows: Result[]) => rows.filter((r) => !failed.includes(r)).length
const tally = (label: string, rows: Result[]) =>
  rows.length
    ? `${greenOf(rows) === rows.length ? "\x1b[32m" : "\x1b[31m"}${greenOf(rows)}/${rows.length} ${label}\x1b[0m`
    : ""
const matchedNothing = results.length === 0 || matchedByName === 0
if (matchedNothing)
  process.stdout.write(
    `\n  \x1b[31mNO RUN UNIT MATCHED\x1b[0m ${ONLY === undefined ? "(nothing to run)" : `--only=${ONLY}`} — ` +
      `unit names are the ones printed by a full run, not directory paths.\n`,
  )
const shardedUnits = results.filter((r) => r.shards)
process.stdout.write(
  `\n${[tally("test units green", testResults), tally("typechecks green", typecheckResults)].filter(Boolean).join("  ·  ")}` +
    `  ·  ${(WALL_MS / 1000).toFixed(1)}s wall` +
    `  ·  ${(totalMs / 1000).toFixed(1)}s of unit time at up to ${peakConcurrency}x${FULL ? "  (--full)" : ""}` +
    `${shardedUnits.length ? `  ·  \x1b[33m${shardedUnits.length} unit(s) SHARDED — degraded\x1b[0m` : ""}` +
    `${pinnedOk.length ? `  ·  \x1b[33m${pinnedOk.length} pinned\x1b[0m` : ""}` +
    `${skipDrift ? "  ·  \x1b[31mskip-ledger drift\x1b[0m" : ""}` +
    `${testCountDrift ? "  ·  \x1b[31mtest-count drift\x1b[0m" : ""}` +
    `${ledgerDrift ? "  ·  \x1b[31mexpected-failure drift\x1b[0m" : ""}` +
    `${peakRegressions.length ? `  ·  \x1b[31m${peakRegressions.length} peak regression(s)\x1b[0m` : ""}\n`,
)
process.exitCode =
  failed.length || skipDrift || testCountDrift || ledgerDrift || matchedNothing || peakRegressions.length ? 1 : 0
