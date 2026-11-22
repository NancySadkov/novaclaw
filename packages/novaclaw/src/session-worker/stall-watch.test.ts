import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { StallLabel } from "@novaclaw/core/util/stall-label"
import { StallWatch } from "./stall-watch"
import { ReapRecord } from "./reap-record"

const blockFor = (ms: number) =>
  process.platform === "win32"
    ? spawnSync("powershell", ["-NoProfile", "-Command", `Start-Sleep -Milliseconds ${ms}`])
    : spawnSync("sleep", [String(ms / 1000)])

describe("the worker's stall watchdog sees past a blocked main thread", () => {
  test("🔴 a main thread stuck in a labelled call is named from the watchdog thread, then its recovery", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "stall-watch-"))
    const file = path.join(dir, StallWatch.RECORD_FILE)
    const stop = StallWatch.start({ file, sessionID: "ses_probe", attemptID: "att_probe" })
    try {
      const leavePhase = StallLabel.enterPhase("turn context-load")
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      StallLabel.within("spawnSync probe-block", () => blockFor(4_000))
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      const records = StallWatch.recordsFor(readFileSync(file, "utf8"), process.pid)
      const stall = records.find((record) => record.kind === "stall")
      expect(stall, "the watchdog thread must write while the main thread is blocked").toBeDefined()
      expect(stall!.current?.label).toBe("spawnSync probe-block")
      expect(stall!.phase?.label).toBe("turn context-load")
      expect(stall!.silentMs).toBeGreaterThanOrEqual(3_000)
      expect(records.some((record) => record.kind === "recovered")).toBe(true)
      leavePhase()
    } finally {
      stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)

  test("🔴 a main loop whose timers stopped is woken by the watchdog's message, and says so", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "stall-wake-"))
    const file = path.join(dir, StallWatch.RECORD_FILE)
    const stop = StallWatch.start({ file, sessionID: "ses_wake", attemptID: "att_wake", tickMs: 600_000 })
    try {
      await new Promise((resolve) => setTimeout(resolve, 6_000))
      const records = StallWatch.recordsFor(readFileSync(file, "utf8"), process.pid)
      const recovered = records.find((record) => record.kind === "recovered")
      expect(recovered, "a loop revived by the wake message must leave a record").toBeDefined()
      expect(recovered!.wakeups).toBeGreaterThanOrEqual(1)
      expect(recovered!.silentMs).toBeGreaterThanOrEqual(StallWatch.WAKE_MS)
    } finally {
      stop()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)

  const watchWake = async (input: {
    readonly phase?: string
    readonly waiting?: boolean
    readonly work?: () => void
  }) => {
    const dir = mkdtempSync(path.join(tmpdir(), "stall-wedge-"))
    const file = path.join(dir, StallWatch.RECORD_FILE)
    let wedged = 0
    const leavePhase = StallLabel.enterPhase(input.phase ?? "turn provider-setup", { waiting: input.waiting === true })
    const stop = StallWatch.start({
      file,
      sessionID: "ses_wedge",
      attemptID: "att_wedge",
      tickMs: 600_000,
      wedgedAfterWakeMs: 3_000,
      onWedged: () => wedged++,
    })
    const working = input.work === undefined ? undefined : setInterval(input.work, 500)
    try {
      await new Promise((resolve) => setTimeout(resolve, 8_000))
      return { wedged, records: StallWatch.recordsFor(readFileSync(file, "utf8"), process.pid) }
    } finally {
      if (working) clearInterval(working)
      stop()
      leavePhase()
      rmSync(dir, { recursive: true, force: true })
    }
  }

  test("🔴 a woken loop whose turn makes no progress is reported wedged, so the supervisor can restart it", async () => {
    const { wedged, records } = await watchWake({})
    expect(wedged).toBe(1)
    const record = records.find((entry) => entry.kind === "wedged")
    expect(record?.phase?.label).toBe("turn provider-setup")
    expect(ReapRecord.stallSentence(records)).toContain("made no progress")
  }, 20_000)

  test("a woken loop that keeps doing turn work is not wedged", async () => {
    const { wedged } = await watchWake({ work: StallLabel.worked })
    expect(wedged).toBe(0)
  }, 20_000)

  test("🔴 heartbeats and other protocol writes are not progress: a turn that only beats is wedged", async () => {
    const { wedged } = await watchWake({
      work: () => StallLabel.within("protocol write 152B", () => undefined),
    })
    expect(wedged).toBe(1)
  }, 20_000)

  test("a woken loop inside a long tool is not wedged", async () => {
    const { wedged } = await watchWake({ phase: "tool bash", waiting: true })
    expect(wedged).toBe(0)
  }, 20_000)

  test("phase labels follow the phases that are actually open", () => {
    const shared = new SharedArrayBuffer(StallLabel.BUFFER_BYTES)
    StallLabel.install(shared)
    const leaveTurn = StallLabel.enterPhase("turn provider-setup")
    const leaveTool = StallLabel.enterPhase("tool bash")
    expect(StallLabel.read(shared).phase?.label).toBe("turn provider-setup > tool bash")
    leaveTool()
    expect(StallLabel.read(shared).phase?.label).toBe("turn provider-setup")
    leaveTurn()
    expect(StallLabel.read(shared).phase?.label ?? "").toBe("")
  })

  test("the reap summary names the call the worker was stuck in", () => {
    expect(
      ReapRecord.stallSentence([
        {
          kind: "stall",
          at: 1,
          pid: 1,
          sessionID: "s",
          attemptID: "a",
          silentMs: 55_000,
          current: { label: "sql select 1", forMs: 55_000 },
          phase: { label: "turn context-load", forMs: 56_000 },
          pendingWrites: 0,
        },
      ]),
    ).toContain('inside "sql select 1" for 55000 ms during turn context-load')
  })
})

test("🔴 a turn that does no work outside a legitimate wait is reported quiet once per episode", async () => {
  const quiet: number[] = []
  StallLabel.worked()
  const stop = StallWatch.watchQuiet({ quietMs: 300, checkMs: 50, report: (ms) => quiet.push(ms) })
  try {
    await Bun.sleep(600)
    expect(quiet).toHaveLength(1)
    expect(quiet[0]).toBeGreaterThanOrEqual(300)
    const leave = StallLabel.enterPhase("tool bash", { waiting: true })
    await Bun.sleep(500)
    leave()
    expect(quiet).toHaveLength(1)
  } finally {
    stop()
  }
})

test("🔴 a wedged worker silences every liveness signal the supervisor reads, so it is reaped", async () => {
  const { readFileSync: read } = await import("node:fs")
  const entry = read(path.join(import.meta.dir, "entrypoint.ts"), "utf8")
  const supervisor = read(path.join(import.meta.dir, "supervisor.ts"), "utf8")
  expect(supervisor).toContain('chunk.includes("[beat-probe]")')
  for (const signal of ['type: "heartbeat"', "`[beat-probe]"]) {
    const at = entry.indexOf(signal)
    expect(at, `${signal} is no longer emitted from entrypoint.ts — repoint this guard`).toBeGreaterThan(-1)
    const interval = entry.lastIndexOf("setInterval(", at)
    expect(entry.slice(interval, at), `${signal} must stop once the worker is wedged`).toContain("wedged")
  }
})

test("a stuck worker can write a heap snapshot that shows Effect's dispatchers", async () => {
  const { Effect } = await import("effect")
  await Effect.runPromise(Effect.yieldNow)
  const dir = mkdtempSync(path.join(tmpdir(), "stall-heap-"))
  try {
    const file = StallWatch.writeHeapSnapshot(dir, process.pid)
    expect(file).toBeDefined()
    const text = readFileSync(file!, "utf8")
    const parsed = JSON.parse(text) as { snapshot?: unknown; strings?: string[] }
    expect(parsed.snapshot).toBeDefined()
    expect(parsed.strings?.includes("MixedSchedulerDispatcher")).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)
