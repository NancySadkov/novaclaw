import { describe, expect, test } from "bun:test"
import { BOOT_PHASES, createBootTimeline, formatSummary, type ProcessMemory } from "./boot-timeline"

const memory = (workingSetBytes: number): ProcessMemory[] => [{ kind: "browser", pid: 1, workingSetBytes }]

const at = (times: number[]) => {
  let index = 0
  return () => times[Math.min(index++, times.length - 1)]!
}

describe("boot timeline", () => {
  test("elapsed is measured from PROCESS START, not from the first mark", () => {
    const timeline = createBootTimeline({
      now: at([1_400, 1_900]),
      processStartedAt: 1_000,
      memory: () => memory(100),
    })
    expect(timeline.mark("electron-ready")?.elapsedMs).toBe(400)
    expect(timeline.mark("sidecar-health")?.elapsedMs).toBe(900)
  })

  test("🔴 a repeated phase is DROPPED, never overwritten", () => {
    const timeline = createBootTimeline({
      now: at([1_100, 9_999_999]),
      processStartedAt: 1_000,
      memory: () => memory(100),
    })
    expect(timeline.mark("first-chat-token")?.elapsedMs).toBe(100)
    expect(timeline.mark("first-chat-token")).toBeUndefined()
    expect(timeline.summary().marks).toHaveLength(1)
    expect(timeline.summary().marks[0]!.elapsedMs).toBe(100)
  })

  test("🔴 a phase that never happened is MISSING, not zero", () => {
    const timeline = createBootTimeline({ now: at([1_050]), processStartedAt: 1_000, memory: () => [] })
    timeline.mark("electron-ready")
    const summary = timeline.summary()
    expect(summary.missing).toEqual(BOOT_PHASES.filter((phase) => phase !== "electron-ready"))
    expect(summary.deltasMs["first-chat-token"]).toBeUndefined()
    expect(formatSummary(summary)).toContain("missing=")
  })

  test("deltas follow the order marks HAPPENED, so a reordered boot has no negative slice", () => {
    const timeline = createBootTimeline({
      now: at([1_100, 1_300, 1_800]),
      processStartedAt: 1_000,
      memory: () => [],
    })
    timeline.mark("electron-ready")
    timeline.mark("window-shown")
    timeline.mark("sidecar-health")
    const summary = timeline.summary()
    expect(summary.marks.map((mark) => mark.phase)).toEqual(["electron-ready", "window-shown", "sidecar-health"])
    expect(summary.deltasMs["window-shown"]).toBe(200)
    expect(summary.deltasMs["sidecar-health"]).toBe(500)
    expect(Object.values(summary.deltasMs).every((value) => value >= 0)).toBe(true)
  })

  test("🔴 a delta is NEVER computed across concurrent tracks", () => {
    const timeline = createBootTimeline({
      now: at([1_100, 1_200, 1_500, 2_000]),
      processStartedAt: 1_000,
      memory: () => [],
    })
    timeline.mark("window-shown")
    timeline.mark("sidecar-start")
    timeline.mark("renderer-interactive")
    timeline.mark("sidecar-spawned")
    const summary = timeline.summary()
    expect(summary.deltasMs["sidecar-spawned"]).toBe(800)
    expect(summary.deltasMs["sidecar-start"]).toBe(100)
    expect(summary.deltasMs["renderer-interactive"]).toBeUndefined()
  })

  test("a clock that reads before process start clamps to 0 rather than going negative", () => {
    const timeline = createBootTimeline({ now: at([900]), processStartedAt: 1_000, memory: () => [] })
    expect(timeline.mark("electron-ready")?.elapsedMs).toBe(0)
  })

  test("memory is read once PER MARK, so a phase can be blamed for what it allocated", () => {
    let calls = 0
    const timeline = createBootTimeline({
      now: at([1_100, 1_200]),
      processStartedAt: 1_000,
      memory: () => {
        calls += 1
        return memory(calls * 1_000_000)
      },
    })
    timeline.mark("electron-ready")
    timeline.mark("window-shown")
    expect(calls).toBe(2)
    expect(timeline.marks().map((mark) => mark.memory[0]!.workingSetBytes)).toEqual([1_000_000, 2_000_000])
  })
})
