#!/usr/bin/env bun

import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { platform } from "node:os"

import { isStandingGuard } from "./lib/guard-record"
import { memoryHeadroom } from "./lib/heavy-guard"

const CEILING_MB = Number(process.env.TSGO_CEILING_MB ?? 4096)
const MEM_LIMIT = process.env.GOMEMLIMIT ?? "3500MiB"
const GC_PERCENT = process.env.GOGC ?? "80"
const CHECK_MS = Number(process.env.TSGO_CHECK_MS ?? 400)
const LOCK_WAIT_MS = Number(process.env.TSGO_LOCK_WAIT_MS ?? 10 * 60_000)

const root = dirname(import.meta.dir)
const lockPath = join(root, "tmp", "tsgo.lock")
const logPath = join(root, "tmp", "tsgo-guard.log")

function log(message: string) {
  try {
    mkdirSync(dirname(logPath), { recursive: true })
    writeFileSync(logPath, `${new Date().toISOString()}  ${message}\n`, { flag: "a" })
  } catch {}
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function acquireLock(): Promise<() => void> {
  const deadline = Date.now() + LOCK_WAIT_MS
  mkdirSync(dirname(lockPath), { recursive: true })
  let announced = false
  for (;;) {
    try {
      writeFileSync(lockPath, String(process.pid), { flag: "wx" })
      return () => {
        try {
          rmSync(lockPath, { force: true })
        } catch {}
      }
    } catch {
      const holder = Number(readFileSync(lockPath, "utf8").trim())
      if (!Number.isFinite(holder) || !alive(holder)) {
        log(`stale lock from pid ${holder} — taking over`)
        try {
          rmSync(lockPath, { force: true })
        } catch {}
        continue
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for the tsgo lock held by pid ${holder}`)
      if (!announced) {
        console.error(`[tsgo] another typecheck is running (pid ${holder}) — queued.`)
        announced = true
      }
      await Bun.sleep(250)
    }
  }
}

function watchMemory(pid: number, intervalMs: number, onSample: (mb: number) => void): () => void {
  const command =
    platform() === "win32"
      ? [
          "powershell",
          "-NoProfile",
          "-Command",
          `while ($true) { $p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; ` +
            `if (-not $p) { break }; [Console]::Out.WriteLine([math]::Round($p.PagedMemorySize64 / 1MB)); ` +
            `[Console]::Out.Flush(); Start-Sleep -Milliseconds ${intervalMs} }`,
        ]
      : ["sh", "-c", `while ps -p ${pid} > /dev/null 2>&1; do ps -o rss= -p ${pid}; sleep ${intervalMs / 1000}; done`]

  const monitor = Bun.spawn(command, { stdout: "pipe", stderr: "ignore" })
  void (async () => {
    const decoder = new TextDecoder()
    let carry = ""
    for await (const chunk of monitor.stdout) {
      carry += decoder.decode(chunk)
      const lines = carry.split(/\r?\n/)
      carry = lines.pop() ?? ""
      for (const line of lines) {
        const value = Number(line.trim())
        if (!Number.isFinite(value) || value <= 0) continue
        onSample(platform() === "win32" ? value : Math.round(value / 1024))
      }
    }
  })()
  return () => {
    try {
      monitor.kill()
    } catch {}
  }
}

const resolverUrl = new URL("../node_modules/@typescript/native-preview/lib/getExePath.js", import.meta.url)
const { default: getExePath } = (await import(resolverUrl.href)) as { default: () => string }
const binary = getExePath()

const args = process.argv.slice(2)
if (process.env.TSGO_SINGLE_THREADED === "1" && !args.includes("--singleThreaded")) args.push("--singleThreaded")

const guardPath = join(root, "tmp", "tsgo-guard.pid")
const GUARD_START_WAIT_MS = 3_000

function standingGuard(): boolean {
  if (!existsSync(guardPath)) return false
  try {
    return isStandingGuard(readFileSync(guardPath, "utf8"), Date.now(), alive)
  } catch {
    return false
  }
}

function ensureGuard() {
  if (platform() !== "win32") return
  try {
    if (standingGuard()) return
    rmSync(guardPath, { force: true })
    const guard = join(root, "script", "tsgo-guard.ps1")
    if (!existsSync(guard)) return
    const shell = Bun.which("pwsh") ?? "powershell"
    const inner = `-NoProfile -ExecutionPolicy Bypass -File "${guard}" -CeilingMB ${CEILING_MB}`
    Bun.spawnSync([
      shell,
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `Start-Process -FilePath "${shell}" -ArgumentList '${inner}' -WindowStyle Hidden`,
    ])
    const deadline = Date.now() + GUARD_START_WAIT_MS
    while (Date.now() < deadline && !standingGuard()) Bun.sleepSync(50)
    if (!standingGuard()) {
      log(`the standing guard did not report within ${GUARD_START_WAIT_MS} ms — running on the in-process watcher`)
      console.error(`[tsgo] the memory guard did not start; the in-process watcher still applies.`)
      return
    }
    log(`started the standing guard at ${CEILING_MB} MB`)
    console.error(`[tsgo] started the memory guard (${CEILING_MB} MB ceiling).`)
  } catch {
    // A guard we could not start must not block a typecheck — the lock below is still in force.
  }
}

ensureGuard()
const release = await acquireLock()

function freeCommitMB(): number | undefined {
  if (platform() !== "win32") return undefined
  const headroom = memoryHeadroom()
  return headroom === undefined ? undefined : Math.round(headroom.commitBytes / 1024 ** 2)
}

const CEILING_MARGIN_MB = 64

const reachedCeiling = (peakMb: number, ceilingMb: number = CEILING_MB): boolean => peakMb >= ceilingMb - CEILING_MARGIN_MB

function attempt(runArgs: readonly string[], memLimit: string): Promise<number | "over-ceiling"> {
  return new Promise((resolve) => {
    let killed = false
    let peak = 0
    const child = spawn(binary, [...runArgs], {
      stdio: "inherit",
      env: { ...process.env, GOMEMLIMIT: memLimit, GOGC: GC_PERCENT },
    })
    const stopWatching =
      child.pid === undefined
        ? () => {}
        : watchMemory(child.pid, CHECK_MS, (mb) => {
            if (killed) return
            if (mb > peak) peak = mb
            if (mb <= CEILING_MB) return
            killed = true
            log(`over ceiling at ${mb} MB | args: ${runArgs.join(" ")}`)
            try {
              if (child.pid !== undefined) process.kill(child.pid, "SIGKILL")
            } catch {}
          })
    child.on("exit", (code, signal) => {
      stopWatching()
      if (peak > 0) log(`tsgo peak ${peak} MB | exit ${killed ? "KILLED" : (code ?? signal)} | args: ${runArgs.join(" ")}`)
      resolve(killed || (code !== 0 && reachedCeiling(peak)) ? "over-ceiling" : signal ? 1 : (code ?? 0))
    })
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => {
        try {
          if (child.pid !== undefined) process.kill(child.pid, "SIGKILL")
        } catch {}
        stopWatching()
        release()
        process.exit(1)
      })
    }
  })
}

const alreadySerial = args.includes("--singleThreaded")
const free = freeCommitMB()
const startSerial = alreadySerial || (free !== undefined && free < CEILING_MB + 1024)
if (startSerial && !alreadySerial)
  console.error(`[tsgo] only ${free} MB of commit free — starting single-threaded to stay under ${CEILING_MB} MB.`)

const firstArgs = startSerial && !alreadySerial ? [...args, "--singleThreaded"] : args
let outcome = await attempt(firstArgs, MEM_LIMIT)

if (outcome === "over-ceiling" && !startSerial) {
  console.error(
    `
[tsgo] over the ${CEILING_MB} MB ceiling — retrying single-threaded, which measured ~1.2 GB cheaper.
`,
  )
  log(`downscaling to --singleThreaded | args: ${args.join(" ")}`)
  outcome = await attempt([...args, "--singleThreaded"], MEM_LIMIT)
}

if (outcome === "over-ceiling") {
  console.error(
    `
[tsgo] still over ${CEILING_MB} MB with concurrency already at 1.
` +
      `[tsgo] Lowering GOMEMLIMIT will not help — this is live heap, not garbage (measured).
` +
      `[tsgo] Typecheck the package you changed: \`cd packages/<name> && bun run typecheck\`.
` +
      `[tsgo] Per-package peaks are 854 MB – 2.2 GB and fit comfortably.
`,
  )
  release()
  process.exit(97)
}

release()
process.exit(outcome)

