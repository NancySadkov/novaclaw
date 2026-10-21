import { describe, expect, test } from "bun:test"
import {
  RECONNECT_BASE_MS,
  RECONNECT_CAP_MS,
  START_POLL_MS,
  STREAM_HEARTBEAT_MS,
  STREAM_START_HEARTBEAT_MS,
  reconnectDelayMs,
  streamHeartbeatMs,
  streamRetryDelayMs,
} from "./reconnect-schedule"

describe("reconnectDelayMs", () => {
  const ceiling = (attempt: number) => reconnectDelayMs(attempt, () => 1)

  test("the first delays grow strictly, and every delay is capped", () => {
    const first = [0, 1, 2, 3, 4].map(ceiling)

    expect(first).toEqual([250, 500, 1000, 2000, 4000])
    for (let i = 1; i < first.length; i += 1) expect(first[i]!).toBeGreaterThan(first[i - 1]!)

    for (const attempt of [7, 8, 20, 100, 5000]) expect(ceiling(attempt)).toBe(RECONNECT_CAP_MS)
    expect(RECONNECT_BASE_MS * 2 ** 100).toBeGreaterThan(RECONNECT_CAP_MS)
  })

  test("the flat 250 ms cadence it replaces is no longer producible past the first attempt", () => {
    const anyRandom = [0, 0.5, 1]
    for (const r of anyRandom) {
      for (const attempt of [3, 6, 12]) {
        expect(reconnectDelayMs(attempt, () => r)).toBeGreaterThan(RECONNECT_BASE_MS)
      }
    }
  })

  test("jitter only ever reduces a delay, and never below half its ceiling", () => {
    for (const attempt of [0, 1, 5, 9]) {
      const top = ceiling(attempt)
      expect(reconnectDelayMs(attempt, () => 0)).toBe(Math.round(top / 2))
      expect(reconnectDelayMs(attempt, () => 0.5)).toBeGreaterThanOrEqual(Math.round(top / 2))
      expect(reconnectDelayMs(attempt, () => 0.5)).toBeLessThanOrEqual(top)
      for (let i = 0; i < 50; i += 1) {
        const drawn = reconnectDelayMs(attempt)
        expect(drawn).toBeGreaterThanOrEqual(Math.round(top / 2))
        expect(drawn).toBeLessThanOrEqual(top)
      }
    }
  })

  test("a negative or fractional attempt cannot escape the schedule", () => {
    expect(reconnectDelayMs(-5, () => 1)).toBe(RECONNECT_BASE_MS)
    expect(reconnectDelayMs(1.9, () => 1)).toBe(500)
  })
})

describe("streamRetryDelayMs", () => {
  test("a start polls flat, and never inherits an accumulated backoff", () => {
    for (const attempt of [0, 1, 5, 8, 40, 5000]) {
      expect(streamRetryDelayMs({ attempt, starting: true }, () => 1)).toBe(START_POLL_MS)
    }
  })

  test("a start never sleeps longer than the ladder once the ladder starts to hurt", () => {
    expect(START_POLL_MS).toBeLessThan(reconnectDelayMs(4, () => 0))
    expect(START_POLL_MS).toBeLessThan(reconnectDelayMs(9, () => 0))
    for (const attempt of [4, 9, 100]) {
      expect(streamRetryDelayMs({ attempt, starting: true })).toBeLessThan(reconnectDelayMs(attempt, () => 0))
    }
  })

  test("not starting is EXACTLY the outage schedule, jitter included", () => {
    for (const attempt of [0, 1, 7, 20]) {
      for (const random of [() => 0, () => 0.5, () => 1]) {
        expect(streamRetryDelayMs({ attempt, starting: false }, random)).toBe(reconnectDelayMs(attempt, random))
      }
    }
  })

  test("the exhausted outage schedule really is the length of the stall it explains", () => {
    const total = (jitter: number) => {
      let elapsed = 0
      for (let attempt = 0; attempt < 7; attempt++) elapsed += reconnectDelayMs(attempt, () => jitter)
      return elapsed
    }
    expect(total(0)).toBeLessThan(30_000)
    expect(total(1)).toBeGreaterThan(27_000)
    expect(START_POLL_MS).toBeLessThan(total(0) / 10)
  })
})

describe("streamHeartbeatMs", () => {
  test("🔴 a start bounds each half-open ATTEMPT, and only a start does", () => {
    expect(streamHeartbeatMs(true)).toBe(STREAM_START_HEARTBEAT_MS)
    expect(streamHeartbeatMs(false)).toBe(STREAM_HEARTBEAT_MS)
  })

  test("the start bound is short against the idle heartbeat, and the idle heartbeat is untouched", () => {
    expect(STREAM_START_HEARTBEAT_MS).toBeLessThan(STREAM_HEARTBEAT_MS / 4)
    expect(STREAM_START_HEARTBEAT_MS * 2).toBeLessThan(32_000 / 2)
  })
})
