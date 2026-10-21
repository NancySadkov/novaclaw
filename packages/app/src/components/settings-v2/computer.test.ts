import { describe, expect, test } from "bun:test"
import { effectOf, showsUnsetWarning, withEffect } from "./computer-rules"

type Rule = { action?: string; resource?: string; effect?: "allow" | "ask" | "deny" }

describe("effectOf reads the FIRST match, because the ruleset is first-match-wins", () => {
  test("no rule for the action means ask — the safe default, not an absence", () => {
    expect(effectOf([])).toBe("ask")
    expect(effectOf([{ action: "bash", effect: "allow" }])).toBe("ask")
  })

  test("a single rule is reported", () => {
    expect(effectOf([{ action: "computer", resource: "*", effect: "allow" }])).toBe("allow")
  })

  test("🔴 a SHADOWED later rule is not reported as if it were in force", () => {
    const rules: Rule[] = [
      { action: "computer", resource: "*", effect: "deny" },
      { action: "computer", resource: "*", effect: "allow" },
    ]
    expect(effectOf(rules)).toBe("deny")
  })
})

describe("withEffect REPLACES rather than appends", () => {
  test("🔴 the new rule lands FIRST, so it is the one that applies", () => {
    const next = withEffect([{ action: "computer", resource: "*", effect: "deny" }], "allow")
    expect(next[0]).toEqual({ action: "computer", resource: "*", effect: "allow" })
    expect(effectOf(next)).toBe("allow")
  })

  test("exactly one rule for the action survives, however many there were", () => {
    const messy: Rule[] = [
      { action: "computer", effect: "deny" },
      { action: "bash", effect: "allow" },
      { action: "computer", effect: "ask" },
    ]
    const next = withEffect(messy, "allow")
    expect(next.filter((r) => r.action === "computer")).toHaveLength(1)
  })

  test("every other rule keeps its relative order", () => {
    const others: Rule[] = [
      { action: "bash", effect: "ask" },
      { action: "read", effect: "allow" },
      { action: "write", effect: "deny" },
    ]
    const next = withEffect([{ action: "computer", effect: "deny" }, ...others], "ask")
    expect(next.slice(1)).toEqual(others)
  })

  test("setting an effect when none existed does not drop the existing rules", () => {
    const others: Rule[] = [{ action: "bash", effect: "ask" }]
    expect(withEffect(others, "deny")).toEqual([{ action: "computer", resource: "*", effect: "deny" }, ...others])
  })

  test("the round trip holds for every effect", () => {
    for (const effect of ["ask", "allow", "deny"] as const)
      expect(effectOf(withEffect([{ action: "computer", effect: "ask" }], effect))).toBe(effect)
  })
})

describe("showsUnsetWarning — the sentence that was untrue on Windows", () => {
  test("never on Windows, whatever the display is", () => {
    expect(showsUnsetWarning({ isWindows: true, display: undefined })).toBe(false)
    expect(showsUnsetWarning({ isWindows: true, display: "" })).toBe(false)
    expect(showsUnsetWarning({ isWindows: true, display: ":0" })).toBe(false)
  })

  test("on X11 it still says so when nothing is bound — the warning is not deleted, only scoped", () => {
    expect(showsUnsetWarning({ isWindows: false, display: undefined })).toBe(true)
    expect(showsUnsetWarning({ isWindows: false, display: "" })).toBe(true)
    expect(showsUnsetWarning({ isWindows: false, display: "   " })).toBe(true)
    expect(showsUnsetWarning({ isWindows: false, display: ":99" })).toBe(false)
  })
})
