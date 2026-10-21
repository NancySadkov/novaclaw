import { describe, expect, test } from "bun:test"
import { OfficerCap } from "./officer-cap"

const officer = (id: string, over: Record<string, unknown> = {}) => ({ id, mode: "primary", kind: "agent", ...over })
const chat = (id: string) => ({ id, mode: "primary", kind: "chat", shortChat: true })
const service = (id: string) => ({ id, mode: "primary", kind: "agent", hidden: true, service: true })

describe("the instance-wide officer ceiling", () => {
  test("counts OFFICERS only — never Chat rows, the owner, or hidden service agents", () => {
    const roster = [
      officer("nova"),
      officer("daedalus"),
      chat("xenia"),
      { id: "owner", mode: "primary", kind: "human" },
      service("background"),
    ] as never
    expect(OfficerCap.count(roster)).toBe(2)
  })

  test("is at capacity at or above the ceiling, never below it", () => {
    const two = [officer("nova"), officer("daedalus")] as never
    expect(OfficerCap.atCapacity({ roster: two, max: 3 })).toBe(false)
    expect(OfficerCap.atCapacity({ roster: two, max: 2 })).toBe(true)
    expect(OfficerCap.atCapacity({ roster: two, max: 1 })).toBe(true)
  })

  test("the refusal names the ceiling, the count, and the route out (retire), never a wait", () => {
    const message = OfficerCap.refusal({ count: 8, max: 8 })
    expect(message).toContain("8")
    expect(message).toContain("maximum")
    expect(message.toLowerCase()).toContain("retire")
    expect(message.toLowerCase()).not.toContain("then ask again")
  })

  test("the shipped default leaves headroom over a fresh instance's four officers", () => {
    expect(OfficerCap.DEFAULT_MAX_OFFICERS).toBeGreaterThan(4)
  })
})
