import { expect, test } from "bun:test"
import path from "node:path"
import { killTreeSync } from "@novaclaw/core/util/kill-tree"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { activeWorkerCount, reapActiveWorkers, spawn } from "../../src/session-worker/supervisor"


const fixture = path.resolve(import.meta.dir, "../fixtures/session-worker.ts")
const lease = {
  sessionID: SessionSchema.ID.make("ses_worker_exit_reaper"),
  attemptID: "exe_worker_exit_reaper",
  generation: 1,
  ownerID: "host-test",
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

test("spawning a worker registers the exit reaper, and the reaper tree-kills what is live", async () => {
  const worker = spawn({
    command: [process.execPath, fixture, "silent"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 120_000,
  })

  try {
    for (let attempt = 0; attempt < 80 && !alive(worker.pid); attempt++) await delay(25)
    expect(alive(worker.pid)).toBe(true)
    expect(activeWorkerCount()).toBeGreaterThan(0)

    expect(process.listeners("exit").includes(reapActiveWorkers)).toBe(true)

    reapActiveWorkers()
    let survived = true
    for (let attempt = 0; attempt < 80 && survived; attempt++) {
      survived = alive(worker.pid)
      if (survived) await delay(25)
    }
    expect(survived).toBe(false)
    expect(activeWorkerCount()).toBe(0)
  } finally {
    killTreeSync(worker.pid)
  }
}, 30_000)
