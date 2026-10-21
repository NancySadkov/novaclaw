import { describe, expect, test } from "bun:test"
import { PermissionV2 } from "./permission"
import {
  ASK_BEFORE_CHANGES_RULES,
  MODE_RULES,
  resolveConfig,
  EFFECTIVE_CONFIG_DEFAULTS,
} from "./session/config-resolve"


const agentDefaults = [
  ...PermissionV2.AMBIENT_SAFE_BASELINE,
  { action: "external_directory_read", resource: "*", effect: "allow" as const },
  { action: "external_directory_write", resource: "*", effect: "ask" as const },
]

const effect = (mode: keyof typeof MODE_RULES, action: string, resource = "src/x.ts") =>
  PermissionV2.evaluate(action, resource, [...agentDefaults, ...MODE_RULES[mode]]).effect

const modeDenies = (mode: keyof typeof MODE_RULES, action: string, resource: string) =>
  PermissionV2.evaluate(action, resource, MODE_RULES[mode]).effect === "deny"

describe("MODE_RULES overlays (1K)", () => {
  test("plan (Analyze) denies the whole mutation cluster AND arbitrary execution", () => {
    for (const action of ["edit", "write", "create", "trash", "external_directory_write"])
      expect(effect("plan", action)).toBe("deny")
    expect(effect("plan", "bash", "rm -rf /")).toBe("deny")
    expect(effect("plan", "bash", "ls")).toBe("deny")
    expect(effect("plan", "js", "process.exit(0)")).toBe("deny")
    expect(effect("plan", "read")).toBe("allow")
    expect(effect("plan", "explore")).toBe("allow")
  })

  test("NEGATIVE CONTROL: strip the execution rules and Analyze stops REFUSING `rm -rf`", () => {
    const preFix = MODE_RULES.plan.filter((rule) => rule.action !== "bash" && rule.action !== "js")
    expect(PermissionV2.evaluate("bash", "rm -rf /", [...agentDefaults, ...preFix]).effect).toBe("ask")
    expect(PermissionV2.evaluate("js", "1+1", [...agentDefaults, ...preFix]).effect).toBe("allow")
    expect(PermissionV2.evaluate("bash", "rm -rf /", preFix).effect).not.toBe("deny")
  })

  test("plan (Analyze) denies the two mutations that hid behind a non-file action name", () => {
    expect(effect("plan", "provision", "test: bun test")).toBe("deny")
    expect(effect("plan", "revert", "src/x.ts")).toBe("deny")
    expect(modeDenies("plan", "provision", "test: rm -rf /")).toBe(true)
    expect(modeDenies("plan", "revert", "src/x.ts")).toBe(true)
    expect(effect("bypass", "provision", "test: bun test")).toBe("ask")
    expect(effect("bypass", "revert", "src/x.ts")).toBe("ask")
  })

  test("NEGATIVE CONTROL: strip those two rules and Analyze stops REFUSING provision/revert", () => {
    const preFix = MODE_RULES.plan.filter((rule) => rule.action !== "provision" && rule.action !== "revert")
    expect(PermissionV2.evaluate("provision", "test: rm -rf /", [...agentDefaults, ...preFix]).effect).toBe("ask")
    expect(PermissionV2.evaluate("revert", "src/x.ts", [...agentDefaults, ...preFix]).effect).toBe("ask")
    expect(PermissionV2.evaluate("provision", "test: rm -rf /", preFix).effect).not.toBe("deny")
    expect(PermissionV2.evaluate("revert", "src/x.ts", preFix).effect).not.toBe("deny")
  })

  test("the ad-hoc-tool hole is CLOSED: an action no rule names now falls through to ask", () => {
    const adHoc = "my_deploy_tool"
    for (const mode of ["plan", "ask", "surgical", "bypass", "yolo"] as const) {
      expect({ mode, effect: effect(mode, adHoc) }).toEqual({ mode, effect: "ask" })
      expect(modeDenies(mode, adHoc, "anything")).toBe(false)
    }
  })

  test("NEGATIVE CONTROL: restore the pre-B4c catch-all and the hole reopens in every mode", () => {
    const preB4c = [{ action: "*", resource: "*", effect: "allow" as const }, ...agentDefaults]
    for (const mode of ["plan", "ask", "surgical", "bypass", "yolo"] as const)
      expect({
        mode,
        effect: PermissionV2.evaluate("my_deploy_tool", "anything", [...preB4c, ...MODE_RULES[mode]]).effect,
      }).toEqual({ mode, effect: "allow" })
  })

  test("a saved allow-always CANNOT soften Analyze's execution deny (mode denies are HARD)", () => {
    const savedAllowAlways = { action: "bash", resource: "*", effect: "allow" as const }
    const all = [...agentDefaults, ...MODE_RULES.plan, savedAllowAlways]
    expect(PermissionV2.evaluate("bash", "rm -rf /", all).effect).toBe("allow")
    expect(modeDenies("plan", "bash", "rm -rf /")).toBe(true)
    expect(modeDenies("plan", "js", "process.exit(0)")).toBe(true)
    expect(modeDenies("ask", "bash", "ls")).toBe(false)
  })

  test("surgical denies only wholesale overwrite — and deliberately never denies execution", () => {
    expect(effect("surgical", "write")).toBe("deny")
    expect(modeDenies("surgical", "edit", "src/x.ts")).toBe(false)
    expect(modeDenies("surgical", "create", "src/x.ts")).toBe(false)
    expect([...MODE_RULES.surgical]).toEqual([{ action: "write", resource: "*", effect: "deny" }])
    expect(modeDenies("surgical", "bash", "ls")).toBe(false)
    expect(modeDenies("surgical", "js", "1+1")).toBe(false)
  })

  test("ask sends the mutation/exec cluster through consent, and reading stays ambient", () => {
    for (const action of ["edit", "write", "create", "trash", "bash"]) expect(effect("ask", action)).toBe("ask")
    expect(effect("ask", "read")).toBe("allow")
    expect(effect("ask", "explore")).toBe("allow")
  })

  test("the `ask` MODE and the askBeforeChanges SWITCH are one list, not two copies of one", () => {
    expect(MODE_RULES.ask).toBe(ASK_BEFORE_CHANGES_RULES)
    const copy = [...ASK_BEFORE_CHANGES_RULES]
    expect(copy).toEqual([...MODE_RULES.ask])
    expect(MODE_RULES.ask).not.toBe(copy)
    expect([...ASK_BEFORE_CHANGES_RULES].map((rule) => rule.action).sort()).toEqual([
      "bash",
      "create",
      "edit",
      "trash",
      "write",
    ])
    expect(ASK_BEFORE_CHANGES_RULES.every((rule) => rule.effect === "ask" && rule.resource === "*")).toBe(true)
  })

  test("a saved allow-always quiets ask-mode consent (saved rules land after the overlay)", () => {
    const all = [
      ...agentDefaults,
      ...MODE_RULES.ask,
      { action: "write", resource: "*", effect: "allow" as const }, // saved allow-always
    ]
    expect(PermissionV2.evaluate("write", "src/x.ts", all).effect).toBe("allow")
    expect(PermissionV2.evaluate("bash", "ls", all).effect).toBe("ask")
  })

  test("bypass allows in-project mutations but external still asks", () => {
    expect(effect("bypass", "write")).toBe("allow")
    expect(effect("bypass", "external_directory_write")).toBe("ask")
  })

  test("all modes read anywhere; only yolo silently opens external writes", () => {
    for (const mode of ["plan", "ask", "surgical", "bypass", "yolo"] as const)
      expect(effect(mode, "external_directory_read")).toBe("allow")
    expect(effect("bypass", "external_directory_write")).toBe("ask")
    expect(effect("yolo", "external_directory_write")).toBe("allow")
  })

  test("a yolo overlay widens file actions only, and leaves a non-file deny standing", () => {
    const rules = [...agentDefaults, { action: "messenger.send", resource: "*", effect: "deny" as const }, ...MODE_RULES.yolo]
    expect(PermissionV2.evaluate("messenger.send", "*", rules).effect).toBe("deny")
  })

  test("mode narrowing: a spawned child cannot escalate past its parent", () => {
    const resolved = resolveConfig(EFFECTIVE_CONFIG_DEFAULTS, [
      { permissionMode: "surgical" },
      { permissionMode: "yolo" }, // child asks for yolo — clamped
    ])
    expect(resolved.permissionMode).toBe("surgical")
  })
})

describe("saved permission rules", () => {
  test("a persisted DENY beats a broad allow at evaluation (saved rules last)", () => {
    const all = [
      ...agentDefaults,
      ...MODE_RULES.bypass,
      { action: "bash", resource: "rm *", effect: "deny" as const }, // saved deny-file
    ]
    expect(PermissionV2.evaluate("bash", "rm -rf /", all).effect).toBe("deny")
    expect(PermissionV2.evaluate("bash", "ls", all).effect).toBe("allow")
  })
})
