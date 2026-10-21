import { describe, expect, test } from "bun:test"
import { classForSessionType, type SessionClass } from "../src/session/scheduler"
import { narrowRootType, type SessionType } from "../src/session/config-resolve"

describe("classForSessionType allocates the interactive lane honestly", () => {
  test("every real type maps to its own class — no silent promotion", () => {
    const cases: Array<[SessionType, SessionClass]> = [
      ["interactive", "interactive"],
      ["sub-agent", "sub-agent"],
      ["goal-oriented", "goal-oriented"],
    ]
    for (const [type, expected] of cases) expect(classForSessionType(type)).toBe(expected)
  })

  test("🔴 a chain fault must not buy the interactive lane", () => {
    expect(classForSessionType(narrowRootType("unknown"))).toBe("goal-oriented")
  })

  test("an absent type is interactive, and that is a documented choice, not a slip", () => {
    expect(classForSessionType(undefined)).toBe("interactive")
  })
})
