import { spawn, type ChildProcess } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, test } from "bun:test"

import { parseGuardRecord } from "./guard-record"

describe.skipIf(process.platform !== "win32")("the tsgo guard bounds itself", () => {
  const IDLE_SECONDS = 3
  const started: ChildProcess[] = []
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(
      started.splice(0).map(
        (child) =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null) return resolve()
            child.on("exit", () => resolve())
            try {
              child.kill()
            } catch {
              resolve()
            }
            setTimeout(resolve, 5_000).unref?.()
          }),
      ),
    )
    for (const dir of dirs.splice(0)) {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // A leftover temp directory is litter, never a failure of what this file tests.
      }
    }
  })

  function startSubject(dir: string): { name: string; child: ChildProcess } {
    const name = `novaclaw-guard-subject-${process.pid}`
    const exe = join(dir, `${name}.exe`)
    copyFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "PING.EXE"), exe)
    const child = spawn(exe, ["-n", "300", "127.0.0.1"], { stdio: "ignore", windowsHide: true })
    started.push(child)
    return { name, child }
  }

  function startGuard(dir: string, subject: string): { child: ChildProcess; pidFile: string; exited: Promise<void> } {
    const pidFile = join(dir, "tsgo-guard.pid")
    const shell = Bun.which("pwsh") ?? "powershell"
    const child = spawn(
      shell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        join(import.meta.dir, "..", "tsgo-guard.ps1"),
        "-LogPath",
        join(dir, "tsgo-guard.log"),
        "-ProcessNames",
        subject,
        "-IdleExitSeconds",
        String(IDLE_SECONDS),
        "-IntervalSeconds",
        "1",
        "-CeilingMB",
        "4000000",
      ],
      { stdio: "ignore", windowsHide: true },
    )
    started.push(child)
    const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()))
    return { child, pidFile, exited }
  }

  const until = async (predicate: () => boolean, ms: number) => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (predicate()) return true
      await Bun.sleep(100)
    }
    return predicate()
  }

  const EXIT_BUDGET_MS = 90_000

  const exitedWithin = async (exited: Promise<void>, ms: number) =>
    Promise.race([exited.then(() => true), Bun.sleep(ms).then(() => false)])

  const exitedEventually = async (exited: Promise<void>) => {
    const started = Date.now()
    const ok = await exitedWithin(exited, EXIT_BUDGET_MS)
    return { ok, ms: Date.now() - started }
  }

  test("it stays up while its subject lives, then exits once the subject is gone", async () => {
    const dir = mkdtempSync(join(os.tmpdir(), "novaclaw-tsgo-guard-"))
    dirs.push(dir)
    const subject = startSubject(dir)
    const guard = startGuard(dir, subject.name)

    expect(await until(() => existsSync(guard.pidFile), 10_000)).toBe(true)

    expect(await exitedWithin(guard.exited, IDLE_SECONDS * 1000 * 2.5)).toBe(false)

    const first = parseGuardRecord(readFileSync(guard.pidFile, "utf8"))
    expect(first?.pid).toBeGreaterThan(0)
    expect(
      await until(() => (parseGuardRecord(readFileSync(guard.pidFile, "utf8"))?.beatMs ?? 0) > first!.beatMs, 5_000),
    ).toBe(true)

    subject.child.kill()
    const gone = await exitedEventually(guard.exited)
    expect(gone.ok, `the guard was still running ${gone.ms} ms after its subject died`).toBe(true)
    expect(existsSync(guard.pidFile)).toBe(false)
  }, 150_000)

  test("it exits when the pid file stops naming it, and leaves the successor's record alone", async () => {
    const dir = mkdtempSync(join(os.tmpdir(), "novaclaw-tsgo-guard-"))
    dirs.push(dir)
    const subject = startSubject(dir)
    const guard = startGuard(dir, subject.name)

    expect(await until(() => existsSync(guard.pidFile), 10_000)).toBe(true)

    const successor = `999999 ${Date.now()}`
    expect(
      await until(() => {
        try {
          writeFileSync(guard.pidFile, successor)
          return true
        } catch {
          return false
        }
      }, 5_000),
    ).toBe(true)

    const gone = await exitedEventually(guard.exited)
    expect(gone.ok, `the guard was still running ${gone.ms} ms after losing the pid file`).toBe(true)
    expect(readFileSync(guard.pidFile, "utf8").trim()).toBe(successor)
  }, 150_000)
})
