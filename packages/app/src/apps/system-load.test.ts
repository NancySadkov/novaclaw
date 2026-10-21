import { describe, expect, test } from "bun:test"
import { systemLoadStats, threadActivity, type SystemLoad } from "./system-load"


const t = (key: string) => key.split(".").pop()!

const load = (over: Partial<SystemLoad> = {}): SystemLoad => ({ running: 0, tps: 0, memory: undefined, ...over })
const byId = (input: SystemLoad, id: string) => systemLoadStats(input, t).find((stat) => stat.id === id)!

describe("the hero readout", () => {
  test("throughput equals every officer and worker rate, even across a status-event race", () => {
    const ids = ["nova", "theron", "theron-worker", "aris", "aris-worker"]
    const rates: Record<string, number> = {
      nova: 2,
      theron: 3,
      "theron-worker": 5,
      aris: 7,
      "aris-worker": 11,
    }
    const working = new Set(["nova", "theron", "theron-worker", "aris"])

    expect(
      threadActivity(
        ids,
        (id) => working.has(id),
        (id) => rates[id],
      ),
    ).toEqual({ running: 4, tps: 28 })
  })

  test("an idle instance still reports, dimmed rather than hidden", () => {
    const running = byId(load(), "running")
    expect(running.value).toBe("0")
    expect(running.tone).toBe("idle")
  })

  test("work in flight reads at full strength", () => {
    const stats = systemLoadStats(load({ running: 3, tps: 47 }), t)
    expect(stats.find((stat) => stat.id === "running")).toMatchObject({ value: "3", tone: undefined })
    expect(stats.find((stat) => stat.id === "throughput")).toMatchObject({ value: "47", tone: undefined })
  })

  test("slow real output stays fractional instead of rounding up to one", () => {
    expect(byId(load({ running: 1, tps: 9 / 37.9 }), "throughput")).toMatchObject({
      value: "0.2",
      tone: undefined,
    })
  })

  test("a running agent between steps shows a dash, never a stalled-looking zero", () => {
    expect(byId(load({ running: 1, tps: 0 }), "throughput")).toMatchObject({ value: "—", tone: "idle" })
  })

  test("memory is a percentage, and a healthy host is NOT painted as a warning", () => {
    const memory = byId(load({ memory: { fraction: 0.653, strained: false } }), "memory")
    expect(memory.value).toBe("65%")
    expect(memory.tone).toBeUndefined()
  })

  test("memory warns only when the INSTANCE says it is strained", () => {
    expect(byId(load({ memory: { fraction: 0.93, strained: false } }), "memory").tone).toBeUndefined()
    expect(byId(load({ memory: { fraction: 0.93, strained: true } }), "memory").tone).toBe("warn")
  })

  test("an unmeasurable host shows a dash, never a reassuring zero", () => {
    const memory = byId(load(), "memory")
    expect(memory.value).toBe("—")
    expect(memory.tone).toBeUndefined()
  })

  test("every stat carries a label slot", () => {
    expect(systemLoadStats(load(), t).map((stat) => stat.label)).toEqual(["running", "throughput", "memory"])
  })
})
