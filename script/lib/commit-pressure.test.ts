import { describe, expect, test } from "bun:test"
import { COMMIT_FLOOR_PCT, HOST_COMMIT_WARN_PCT, pressureLine } from "./commit-pressure"

describe("host-commit pressure lines", () => {
  test("🔴 a hot unit's ordinary operating point says NOTHING", () => {
    expect(pressureLine(74, 85)).toBeUndefined()
    expect(pressureLine(80, 85)).toBeUndefined()
  })

  test("a hot unit above its OWN line warns, and names the line", () => {
    const line = pressureLine(86, 85)
    expect(line?.level).toBe("warning")
    expect(line?.text).toContain("this unit's line is 85%")
  })

  test("an ordinary unit still uses the default line, with no parenthetical", () => {
    const line = pressureLine(76, HOST_COMMIT_WARN_PCT)
    expect(line?.level).toBe("warning")
    expect(line?.text).not.toContain("this unit's line")
    expect(pressureLine(74, HOST_COMMIT_WARN_PCT)).toBeUndefined()
  })

  test("🔴 the FLOOR is independent of a raised warning line", () => {
    const line = pressureLine(COMMIT_FLOOR_PCT, 85)
    expect(line?.level).toBe("FLOOR")
    expect(pressureLine(95, 999)?.level).toBe("FLOOR")
  })

  test("an unmeasured reading is silent, not a zero", () => {
    expect(pressureLine(undefined, 75)).toBeUndefined()
  })
})
