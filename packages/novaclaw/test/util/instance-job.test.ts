import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"

const FIXTURE = path.join(import.meta.dir, "..", "fixture", "instance-job-tree.ts")

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

async function grandchildSurvivesParentHardKill(mode: "adopt" | "plain"): Promise<boolean> {
  await using tmp = await tmpdir()
  const pidFile = path.join(tmp.path, "grandchild.pid")
  const parent = Bun.spawn([process.execPath, FIXTURE, mode, pidFile], { stdio: ["ignore", "ignore", "ignore"] })

  let grandchild = 0
  for (let i = 0; i < 200 && grandchild === 0; i++) {
    grandchild = Number.parseInt(await fs.readFile(pidFile, "utf8").catch(() => ""), 10) || 0
    if (!grandchild) await new Promise((resolve) => setTimeout(resolve, 25))
  }
  expect(grandchild).toBeGreaterThan(0)
  expect(alive(grandchild)).toBe(true)

  Bun.spawnSync(["taskkill", "/pid", String(parent.pid), "/f"], { stdio: ["ignore", "ignore", "ignore"] })
  await parent.exited.catch(() => undefined)

  for (let i = 0; i < 200 && alive(grandchild); i++) await new Promise((resolve) => setTimeout(resolve, 25))
  const survived = alive(grandchild)
  if (survived) {
    try {
      process.kill(grandchild, "SIGKILL")
    } catch {
      /* already gone */
    }
  }
  return survived
}

describe("InstanceJob — the OS reaps what a hard stop leaves", () => {
  test("a detached grandchild dies with its adopting parent, and survives without it", async () => {
    if (process.platform !== "win32") return
    expect(await grandchildSurvivesParentHardKill("adopt")).toBe(false)
    expect(await grandchildSurvivesParentHardKill("plain")).toBe(true)
  }, 30000)
})
