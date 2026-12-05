import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { killTreeSync } from "@novaclaw/core/util/kill-tree"
import { spawn } from "../../src/session-worker/supervisor"
import { tmpdir } from "../fixture/fixture"

const fixture = path.resolve(import.meta.dir, "../fixtures/session-worker-entrypoint.ts")
const lease = {
  sessionID: SessionSchema.ID.make("ses_worker_detached_grandchild"),
  attemptID: "exe_worker_detached_grandchild",
  generation: 1,
  ownerID: "host-test",
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function readPid(file: string): Promise<number> {
  for (let attempt = 0; attempt < 400; attempt++) {
    const pid = Number.parseInt(await fs.readFile(file, "utf8").catch(() => ""), 10) || 0
    if (pid) return pid
    await delay(50)
  }
  return 0
}

test("a process an agent shell detaches through cscript or start /b dies when the session's worker is stopped", async () => {
  if (process.platform !== "win32") return
  await using tmp = await tmpdir()
  const worker = spawn({
    command: [process.execPath, fixture, "detach", tmp.path],
    lease,
    directory: tmp.path,
    force: false,
    startupTimeoutMs: 15_000,
    heartbeatTimeoutMs: 120_000,
    interruptGraceMs: 2_000,
  })
  const orphans: number[] = []
  try {
    const viaScript = await readPid(path.join(tmp.path, "cscript.pid"))
    const viaStart = await readPid(path.join(tmp.path, "start.pid"))
    orphans.push(viaScript, viaStart)
    const shellOutput = await fs.readFile(path.join(tmp.path, "shell.out"), "utf8").catch(() => "")
    expect({ exit: await fs.readFile(path.join(tmp.path, "shell.exit"), "utf8"), shellOutput }).toMatchObject({ exit: "0" })
    expect(viaScript).toBeGreaterThan(0)
    expect(viaStart).toBeGreaterThan(0)
    expect([alive(viaScript), alive(viaStart)]).toEqual([true, true])

    expect(await worker.interrupt()).toEqual({ type: "interrupted" })

    for (let attempt = 0; attempt < 100 && orphans.some(alive); attempt++) await delay(50)
    expect({ cscript: alive(viaScript), startB: alive(viaStart) }).toEqual({ cscript: false, startB: false })
  } finally {
    killTreeSync(worker.pid)
    for (const pid of orphans) if (pid && alive(pid)) killTreeSync(pid)
  }
}, 60_000)
