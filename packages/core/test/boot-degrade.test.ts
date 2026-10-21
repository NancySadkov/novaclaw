import { describe, expect, test } from "bun:test"
import fsSync from "node:fs"
import path from "node:path"
import { Global } from "@novaclaw/core/global"
import { tmpdir } from "./fixture/tmpdir"

const FIXTURE = path.join(import.meta.dir, "fixture", "boot-degrade.ts")

interface Report {
  status: Global.DirectoryStatus
  data: string
  tmp: string
  log: string
  unguarded: ReadonlyArray<{ directory: string; threw: boolean }>
  unguardedLogger: "failed" | "opened"
  guardedLogger: "stderr" | "file" | "DIED"
  booted: boolean
  logFileContent: string | null
}

async function boot(home: string): Promise<{ report: Report; stderr: string; exitCode: number }> {
  const child = Bun.spawn([process.execPath, FIXTURE], {
    env: { ...process.env, NOVACLAW_HOME: home },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  const line = stdout.trim().split("\n").at(-1) ?? ""
  if (!line.startsWith("{"))
    throw new Error(`the boot fixture printed no report (exit ${exitCode}).\nstdout: ${stdout}\nstderr: ${stderr}`)
  return { report: JSON.parse(line) as Report, stderr, exitCode }
}

describe("Global's directory creation", () => {
  test("the seven directories are named by a pure function, and creating them reports rather than throws", async () => {
    await using dir = await tmpdir()
    const layout = {
      data: path.join(dir.path, "data"),
      cache: path.join(dir.path, "cache"),
      config: path.join(dir.path, "config"),
      state: path.join(dir.path, "state"),
    }
    const wanted = Global.directoriesOf(layout, path.join(dir.path, "tmp"))
    expect(wanted).toHaveLength(7)
    expect(Global.ensureDirectories(wanted)).toEqual([])
    expect(wanted.every((entry) => fsSync.statSync(entry).isDirectory())).toBe(true)

    const blocker = path.join(dir.path, "blocker")
    fsSync.writeFileSync(blocker, "not a directory")
    const doomed = [path.join(blocker, "a"), path.join(blocker, "b")]
    expect(() => fsSync.mkdirSync(doomed[0]!, { recursive: true })).toThrow()
    const faults = Global.ensureDirectories(doomed)
    expect(faults.map((fault) => fault.directory)).toEqual(doomed)
    expect(faults.every((fault) => fault.message.length > 0)).toBe(true)
  })

  test("an unusable home stays selected and reports its failure without using system temp", async () => {
    await using dir = await tmpdir()
    const blocker = path.join(dir.path, "blocker")
    fsSync.writeFileSync(blocker, "not a directory")

    const { report, stderr, exitCode } = await boot(path.join(blocker, "home"))

    expect(report.unguarded.length).toBeGreaterThan(0)
    expect(report.unguarded.every((entry) => entry.threw)).toBe(true)

    expect(exitCode).toBe(0)
    expect(report.booted).toBe(true)
    expect(report.status.state).toBe("degraded")
    if (report.status.state !== "degraded") throw new Error("unreachable")
    expect(report.data).toBe(path.join(blocker, "home", "data"))
    expect(report.tmp).toBe(path.join(report.data, "tmp"))
    expect(report.status.failures.length).toBeGreaterThanOrEqual(3)
    expect(stderr).toContain("[novaclaw] WARNING")
    expect(stderr).toContain(path.join(blocker, "home", "data"))
    expect(stderr).toContain("--home <dir>")
  })

  test("a healthy home is untouched — no warning, no relocation (negative control)", async () => {
    await using dir = await tmpdir()
    const { report, stderr, exitCode } = await boot(path.join(dir.path, "home"))

    expect(exitCode).toBe(0)
    expect(report.status.state).toBe("ok")
    expect(report.booted).toBe(true)
    expect(report.unguarded.every((entry) => entry.threw)).toBe(false)
    expect(report.unguardedLogger).toBe("opened")
    expect(report.guardedLogger).toBe("file")
    expect(stderr).not.toContain("[novaclaw] WARNING")

    expect(report.logFileContent).toContain('message="boot-degrade probe reached the logger"')
    expect(report.logFileContent).toContain("level=INFO")
    expect(report.logFileContent!.endsWith("\n")).toBe(true)
  })
})

describe("Observability's file logger", () => {
  test("an unwritable log directory falls back to stderr — the boot still comes up", async () => {
    await using dir = await tmpdir()
    const home = path.join(dir.path, "home")
    fsSync.mkdirSync(path.join(home, "data"), { recursive: true })
    fsSync.writeFileSync(path.join(home, "data", "log"), "not a directory")

    const { report, stderr, exitCode } = await boot(home)

    expect(report.unguardedLogger).toBe("failed")

    expect(exitCode).toBe(0)
    expect(report.booted).toBe(true)
    expect(report.guardedLogger).toBe("stderr")
    expect(stderr).toContain('message="boot-degrade probe reached the logger"')
    expect(stderr).toContain("level=INFO")
    expect(stderr).toContain("[novaclaw] WARNING: could not write the log file")

    expect(report.status.state).toBe("degraded")
    expect(report.data).toBe(path.join(home, "data"))
    if (report.status.state !== "degraded") throw new Error("unreachable")
    expect(report.status.failures.map((fault) => fault.directory)).toEqual([path.join(home, "data", "log")])
  })
})
