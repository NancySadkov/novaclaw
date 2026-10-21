import { describe, expect, test } from "bun:test"
import { shouldCheckForSteer } from "./llm"


const base = { sawToolCall: false, alreadyCut: false, now: 10_000, lastCheck: 0 }

describe("shouldCheckForSteer", () => {
  test("checks during plain generation once the throttle has elapsed", () => {
    expect(shouldCheckForSteer(base)).toBe(true)
  })

  test("NEVER checks once a tool call has been emitted this step", () => {
    expect(shouldCheckForSteer({ ...base, sawToolCall: true })).toBe(false)
    expect(shouldCheckForSteer({ ...base, sawToolCall: true, now: 10_000_000, lastCheck: 0 })).toBe(false)
  })

  test("does not re-cut a stream it has already cut", () => {
    expect(shouldCheckForSteer({ ...base, alreadyCut: true })).toBe(false)
  })

  test("throttles: no DB hit on every streamed token", () => {
    expect(shouldCheckForSteer({ ...base, now: 100, lastCheck: 0 })).toBe(false)
    expect(shouldCheckForSteer({ ...base, now: 399, lastCheck: 0 })).toBe(false)
    expect(shouldCheckForSteer({ ...base, now: 400, lastCheck: 0 })).toBe(true)
  })
})
