import { describe, expect, test } from "bun:test"
import { PermissionV2 } from "@novaclaw/core/permission"
import type { Permission } from "@novaclaw/schema/permission"


const rules = (...items: Array<[string, string, Permission.Effect]>): Permission.Ruleset =>
  items.map(([action, resource, effect]) => ({ action, resource, effect }))

const verdict = (base: Permission.Ruleset, constraint: Permission.Ruleset, action = "bash", resource = "ls") =>
  PermissionV2.evaluateNarrowed(action, resource, [base], [constraint]).effect

describe("a project may only narrow", () => {
  test("🔴 a project CANNOT turn an operator's deny into an allow", () => {
    expect(verdict(rules(["*", "*", "deny"]), rules(["*", "*", "allow"]))).toBe("deny")
  })

  test("🔴 a project CANNOT turn an ask into an allow", () => {
    expect(verdict(rules(["*", "*", "ask"]), rules(["*", "*", "allow"]))).toBe("ask")
  })

  test("a project CAN tighten allow → ask, and allow → deny", () => {
    expect(verdict(rules(["*", "*", "allow"]), rules(["bash", "*", "ask"]))).toBe("ask")
    expect(verdict(rules(["*", "*", "allow"]), rules(["bash", "*", "deny"]))).toBe("deny")
  })

  test("a project CAN tighten ask → deny", () => {
    expect(verdict(rules(["*", "*", "ask"]), rules(["bash", "*", "deny"]))).toBe("deny")
  })

  test("🔴 a constraint with NO matching rule changes NOTHING", () => {
    expect(verdict(rules(["*", "*", "allow"]), [])).toBe("allow")
    expect(verdict(rules(["*", "*", "allow"]), rules(["webfetch", "*", "deny"]))).toBe("allow")
  })

  test("within one ruleset the LAST matching rule still wins — narrowing is BETWEEN rulesets", () => {
    expect(verdict(rules(["*", "*", "allow"]), rules(["*", "*", "deny"], ["bash", "ls", "ask"]))).toBe("ask")
  })

  test("the verdict keeps the ORIGIN rule, so a caller can say which file denied them", () => {
    const winner = PermissionV2.evaluateNarrowed(
      "bash",
      "rm -rf /",
      [rules(["*", "*", "allow"])],
      [rules(["bash", "rm*", "deny"])],
    )
    expect(winner.resource).toBe("rm*")
    expect(winner.effect).toBe("deny")
  })

  test("several constraints compose, and the most restrictive wins regardless of order", () => {
    const base = [rules(["*", "*", "allow"])]
    const ask = rules(["bash", "*", "ask"])
    const deny = rules(["bash", "*", "deny"])
    expect(PermissionV2.evaluateNarrowed("bash", "ls", base, [ask, deny]).effect).toBe("deny")
    expect(PermissionV2.evaluateNarrowed("bash", "ls", base, [deny, ask]).effect).toBe("deny")
  })

  test("with no rule anywhere the default is still ASK, not allow", () => {
    expect(PermissionV2.evaluateNarrowed("bash", "ls", [[]], [[]]).effect).toBe("ask")
  })

  test("matchRule distinguishes silence from an explicit ask", () => {
    expect(PermissionV2.matchRule("bash", "ls", [])).toBeUndefined()
    expect(PermissionV2.matchRule("bash", "ls", rules(["bash", "*", "ask"]))?.effect).toBe("ask")
  })
})
