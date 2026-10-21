import { describe, expect, test } from "bun:test"
import { WorkerBudget } from "@/storage/worker-budget"
import { ProcessCommit } from "@novaclaw/core/util/process-commit"


const MIB = 1024 * 1024
const limits = { perWorkerBytes: 2048 * MIB, fleetBytes: 6144 * MIB, consecutiveSamples: 3 }

test("the fleet ceiling leaves two thirds of host memory outside session workers", () => {
  expect(WorkerBudget.fleetLimitBytes(12 * 1024 * MIB)).toBe(4 * 1024 * MIB)
  expect(WorkerBudget.fleetLimitBytes(3 * 1024 * MIB)).toBe(2 * 1024 * MIB)
})

describe("who gets shed", () => {
  test("a healthy fleet is left alone", () => {
    const readings = [
      { pid: 1, bytes: 900 * MIB },
      { pid: 2, bytes: 800 * MIB },
    ]
    expect(WorkerBudget.decide({ readings, streak: 5, limits })).toEqual({ action: "none" })
  })

  test("no readings is NOT a reason to kill anything", () => {
    expect(WorkerBudget.decide({ readings: [], streak: 99, limits })).toEqual({ action: "none" })
  })

  test("a first breach WARNS rather than killing", () => {
    const readings = [{ pid: 7, bytes: 3000 * MIB }]
    const decision = WorkerBudget.decide({ readings, streak: 0, limits })
    expect(decision.action).toBe("warn")
    expect(decision.action === "warn" && decision.pid).toBe(7)
    expect(decision.action === "warn" && decision.breach).toBe("per-worker")
  })

  test("a breach that PERSISTS sheds the offender", () => {
    const readings = [{ pid: 7, bytes: 3000 * MIB }]
    expect(WorkerBudget.decide({ readings, streak: 2, limits })).toEqual({
      action: "shed",
      breach: "per-worker",
      pid: 7,
      reason: "session worker 7 holds 3000 MiB against a 2048 MiB ceiling",
      limitBytes: limits.perWorkerBytes,
    })
  })

  test("🔴 a fleet that is individually fine but TOGETHER over is caught", () => {
    const readings = [
      { pid: 1, bytes: 1800 * MIB },
      { pid: 2, bytes: 1800 * MIB },
      { pid: 3, bytes: 1800 * MIB },
      { pid: 4, bytes: 1800 * MIB },
    ]
    for (const reading of readings) expect(reading.bytes).toBeLessThan(limits.perWorkerBytes)
    const decision = WorkerBudget.decide({ readings, streak: 2, limits })
    expect(decision.action).toBe("shed")
    expect(decision.action === "shed" && decision.reason).toContain("4 session workers")
    expect(decision.action === "shed" && decision.breach).toBe("fleet")
  })

  test("shedding takes the HEAVIEST — the one that buys room", () => {
    const readings = [
      { pid: 1, bytes: 1000 * MIB },
      { pid: 2, bytes: 4000 * MIB },
      { pid: 3, bytes: 1200 * MIB },
    ]
    expect(WorkerBudget.decide({ readings, streak: 2, limits })).toMatchObject({ action: "shed", pid: 2 })
  })

  test("the reason names the SPECIFIC breach, not 'memory is high'", () => {
    const single = WorkerBudget.decide({ readings: [{ pid: 9, bytes: 9000 * MIB }], streak: 9, limits })
    expect(single.action === "shed" && single.reason).toMatch(/worker 9 holds \d+ MiB/)
  })
})

describe("the instrument", () => {
  test("parses pid/bytes pairs and ignores everything else", () => {
    const text = ["PID  Bytes", "1234 5368709120", "", "  99 0  ", "garbage", "-1 500"].join("\n")
    expect(ProcessCommit.parseLines(text)).toEqual([
      { pid: 1234, bytes: 5368709120 },
      { pid: 99, bytes: 0 },
    ])
  })

  test("a zero is a real answer; a non-number is not", () => {
    expect(ProcessCommit.parseLines("5 0")).toEqual([{ pid: 5, bytes: 0 }])
    expect(ProcessCommit.parseLines("5 NaN")).toEqual([])
  })

  test("reads VmRSS out of a /proc status block", () => {
    const status = ["Name:\tbun", "VmSize:\t 9999999 kB", "VmRSS:\t 2621440 kB", "Threads:\t12"].join("\n")
    expect(ProcessCommit.parseProcStatus(status)).toBe(2621440 * 1024)
    expect(ProcessCommit.parseProcStatus("Name:\tbun")).toBeUndefined()
  })

  test("an empty fleet costs NOTHING — no process is spawned", async () => {
    const sample = await ProcessCommit.sample([])
    expect(sample.readings).toEqual([])
  })

  test("an unsupported platform says so rather than reporting zero", async () => {
    const sample = await ProcessCommit.sample([1], "aix")
    expect(sample.unavailable).toBeDefined()
    expect(sample.readings).toEqual([])
  })

  test("the metric rides WITH the reading, and differs by platform", async () => {
    expect((await ProcessCommit.sample([], "win32")).metric).toBe("commit")
    expect((await ProcessCommit.sample([], "linux")).metric).toBe("rss")
  })
})
