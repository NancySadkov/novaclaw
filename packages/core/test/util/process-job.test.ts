import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "../fixture/tmpdir"
import { ProcessJob } from "../../src/util/process-job"
import { JhProcessRunner } from "../../src/jh/process-runner"
import { Effect } from "effect"

const FIXTURE = path.join(import.meta.dir, "..", "fixture", "process-job-tree.ts")

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function readPid(file: string): Promise<number> {
  for (let i = 0; i < 200; i++) {
    const pid = Number.parseInt(await fs.readFile(file, "utf8").catch(() => ""), 10) || 0
    if (pid) return pid
    await delay(25)
  }
  return 0
}

async function goneWithin(pid: number): Promise<boolean> {
  for (let i = 0; i < 200 && alive(pid); i++) await delay(25)
  const gone = !alive(pid)
  if (!gone) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {}
  }
  return gone
}

async function grandchildDiesWithParentHardKill(mode: "adopt" | "plain"): Promise<boolean> {
  await using tmp = await tmpdir()
  const pidFile = path.join(tmp.path, "grandchild.pid")
  const parent = Bun.spawn([process.execPath, FIXTURE, mode, pidFile], { stdio: ["ignore", "ignore", "ignore"] })
  const grandchild = await readPid(pidFile)
  expect(grandchild).toBeGreaterThan(0)
  expect(alive(grandchild)).toBe(true)
  Bun.spawnSync(["taskkill", "/pid", String(parent.pid), "/f"], { stdio: ["ignore", "ignore", "ignore"] })
  await parent.exited.catch(() => undefined)
  return goneWithin(grandchild)
}

describe("ProcessJob — the OS reaps what ancestry-based reaping cannot see", () => {
  test("a detached grandchild dies with its adopting parent, and survives without it", async () => {
    if (process.platform !== "win32") return
    expect(await grandchildDiesWithParentHardKill("adopt")).toBe(true)
    expect(await grandchildDiesWithParentHardKill("plain")).toBe(false)
  }, 30000)

  test("terminating a contained child's job kills the orphan its exited parent left behind", async () => {
    if (process.platform !== "win32") return
    await using tmp = await tmpdir()
    const pidFile = path.join(tmp.path, "grandchild.pid")
    const parent = Bun.spawn([process.execPath, FIXTURE, "orphan", pidFile], { stdio: ["ignore", "ignore", "ignore"] })
    const contained = ProcessJob.contain(parent.pid)
    expect(contained).toBeDefined()
    try {
      const grandchild = await readPid(pidFile)
      expect(grandchild).toBeGreaterThan(0)
      await parent.exited
      expect(alive(grandchild)).toBe(true)
      contained!.terminate()
      expect(await goneWithin(grandchild)).toBe(true)
    } finally {
      contained?.close()
    }
  }, 30000)

  test("a bounded runner's command takes the orphans it detached down with it when the run ends", async () => {
    if (process.platform !== "win32") return
    await using tmp = await tmpdir()
    const pidFile = path.join(tmp.path, "grandchild.pid")
    const runner = JhProcessRunner.plannedRunner({
      plan: () => ({ file: process.execPath, args: [FIXTURE, "orphan", pidFile] }),
    })
    const result = await Effect.runPromise(runner.run({ command: "orphan", cwd: tmp.path, timeoutMs: 20_000 }))
    expect(result.exitCode).toBe(0)
    const grandchild = await readPid(pidFile)
    expect(grandchild).toBeGreaterThan(0)
    expect(await goneWithin(grandchild)).toBe(true)
  }, 30000)
})
