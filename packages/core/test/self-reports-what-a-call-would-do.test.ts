import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { PermissionV2 } from "@novaclaw/core/permission"
import { SelfTool } from "@novaclaw/core/tool/self"


const allow = (action: string, resource: string) => ({ action, resource, effect: "allow" as const })
const deny = (action: string, resource: string) => ({ action, resource, effect: "deny" as const })
const verdict = (rules: PermissionV2.Ruleset, who = "theron") => PermissionV2.evaluate("colleague", who, rules).effect

describe("what the scan got wrong, and the evaluator gets right", () => {
  test("🔴 ORDER: a later deny wins over an earlier allow", () => {
    expect(verdict([allow("colleague", "*"), deny("colleague", "*")])).toBe("deny")
  })

  test('🔴 WILDCARDS: an `action: "*"` deny is invisible to an `=== "colleague"` test', () => {
    expect(verdict([allow("colleague", "*"), deny("*", "*")])).toBe("deny")
  })

  test('🔴 …and an `action: "*"` ALLOW counts, which the scan also missed', () => {
    expect(verdict([allow("*", "*")])).toBe("allow")
  })

  test("a NARROW allow names one colleague, and does not leak to another", () => {
    const rules = [allow("colleague", "bookkeeper")]
    expect(verdict(rules, "bookkeeper")).toBe("allow")
    expect(verdict(rules, "trader")).not.toBe("allow")
  })

  test("an empty ruleset does not silently allow", () => {
    expect(verdict([])).not.toBe("allow")
  })
})

describe("what `self` reports", () => {
  const ROSTER = [
    { id: "theron", mode: "primary" },
    { id: "bookkeeper", mode: "primary" },
    { id: "explore", mode: "subagent" },
    { id: "build", mode: "primary" },
  ]

  const can = (input: { allowed?: readonly string[]; paused?: boolean }) => {
    const asked: string[] = []
    const result = Effect.runSync(
      SelfTool.addressableByMe({
        own: { paused: input.paused },
        selfID: "aris",
        roster: ROSTER,
        verdict: (colleague) => {
          asked.push(colleague)
          return Effect.succeed((input.allowed ?? []).includes(colleague))
        },
      }),
    )
    return { result, asked }
  }

  test("🔴 it reports what the call would do — allowed for one colleague is CAN", () => {
    expect(can({ allowed: ["bookkeeper"] }).result).toBe(true)
  })

  test("🔴 refused everywhere is CANNOT, however permissive the agent's own rules are", () => {
    expect(can({ allowed: [] }).result).toBe(false)
  })

  test("🔴 a PAUSED colleague reports false without asking anybody", () => {
    const { result, asked } = can({ allowed: ["theron"], paused: true })
    expect(result).toBe(false)
    expect(asked).toEqual([])
  })

  test("⚠️ SELF, sub-agents and postures are never asked about", () => {
    expect(can({ allowed: [] }).asked).toEqual(["theron", "bookkeeper"])
  })

  test('⚠️ it STOPS at the first yes — the question is "any", not "all"', () => {
    expect(can({ allowed: ["theron"] }).asked).toEqual(["theron"])
  })

  test("an empty roster reports false rather than throwing", () => {
    expect(
      Effect.runSync(
        SelfTool.addressableByMe({ own: {}, selfID: "aris", roster: [], verdict: () => Effect.succeed(true) }),
      ),
    ).toBe(false)
  })
})
