import { describe, expect, test } from "bun:test"
import { AgentPlugin } from "@novaclaw/core/plugin/agent"
import { whollyDisabled } from "@novaclaw/core/tool/registry"
import { evaluate } from "@novaclaw/core/permission"


const floorFor = (officer: boolean) => AgentPlugin.floor({ scratchDirs: [], officer })

describe("the officer floor and the model's horizon", () => {
  test("🔴 `colleague` is on EVERY horizon — officer, non-officer, and worker alike", () => {
    expect(whollyDisabled("colleague", floorFor(true))).toBe(false)
    expect(whollyDisabled("colleague", floorFor(false))).toBe(false)
    expect(evaluate("colleague", "*", floorFor(false)).effect).toBe("allow")
    expect(floorFor(false)).toContainEqual({ action: "colleague", resource: "*", effect: "allow" })
  })

  test("🔴 the `officer` dial still widens the floor — `computer` is the surviving asymmetry", () => {
    const spread = (rules: readonly { action: string }[]) => new Set(rules.map((rule) => rule.action))
    expect(spread(floorFor(false)).has("colleague")).toBe(true)
    expect(spread(floorFor(true)).has("colleague")).toBe(true)
    expect(spread(floorFor(true)).has("computer")).toBe(true)
    expect(spread(floorFor(false)).has("computer")).toBe(false)
  })

  test("NEGATIVE CONTROL: a deny on a narrow resource withdraws nothing", () => {
    expect(whollyDisabled("edit", [{ action: "edit", resource: "/books/*", effect: "deny" }])).toBe(false)
    expect(whollyDisabled("edit", [{ action: "edit", resource: "*", effect: "deny" }])).toBe(true)
  })

  test("a user's later rule still wins — the floor is a floor, not a lock", () => {
    expect(whollyDisabled("edit", [...floorFor(false), { action: "edit", resource: "*", effect: "allow" }])).toBe(
      false,
    )
  })
})

describe("computer use is opt-out per officer", () => {
  const BIND = "bind-windows-app/novaclaw.exe"

  test("an officer is allowed the bare action AND the bind resource it asserts", () => {
    const ruleset = floorFor(true)
    expect(evaluate("computer", "*", ruleset).effect).toBe("allow")
    expect(evaluate("computer", BIND, ruleset).effect).toBe("allow")
  })

  test("a non-officer is refused, exactly as it was before officers were granted anything", () => {
    expect(evaluate("computer", BIND, floorFor(false)).effect).toBe("ask")
  })

  test("the opt-out is a `deny` on `*`: it refuses AND withdraws the tool from the horizon", () => {
    const optedOut = [...floorFor(true), { action: "computer" as const, resource: "*", effect: "deny" as const }]
    expect(evaluate("computer", BIND, optedOut).effect).toBe("deny")
    expect(whollyDisabled("computer", optedOut)).toBe(true)
  })

  test("NEGATIVE CONTROL: a deny narrower than `*` would refuse without withdrawing", () => {
    const narrow = [...floorFor(true), { action: "computer" as const, resource: BIND, effect: "deny" as const }]
    expect(evaluate("computer", BIND, narrow).effect).toBe("deny")
    expect(whollyDisabled("computer", narrow)).toBe(false)
  })
})
