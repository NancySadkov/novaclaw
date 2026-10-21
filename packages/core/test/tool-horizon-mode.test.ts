import { describe, expect, test } from "bun:test"
import { PermissionV2 } from "@novaclaw/core/permission"
import { whollyDisabled } from "@novaclaw/core/tool/registry"

const horizon = (input: Partial<Parameters<typeof PermissionV2.horizonLayers>[0]>) =>
  PermissionV2.horizonLayers({ agent: undefined, mode: "bypass", resolved: {}, rootType: "interactive", ...input })
const withdrawn = (action: string, layers: ReadonlyArray<PermissionV2.Ruleset>) =>
  layers.some((layer) => whollyDisabled(action, layer))

describe("the tool horizon sees what the evaluator will refuse", () => {
  test("🔴 Analyze withdraws the tools it always refuses, and keeps the ones its carve-out allows", () => {
    const rules = horizon({ mode: "plan" })
    for (const action of ["bash", "js", "trash", "provision", "revert"])
      expect(withdrawn(action, rules), action).toBe(true)
    for (const action of ["edit", "write", "create", "external_directory_write"])
      expect(withdrawn(action, rules), action).toBe(false)
  })

  test("Build (bypass) withdraws nothing by mode alone; the agent's own wildcard deny still does", () => {
    expect(["bash", "edit", "write"].some((action) => withdrawn(action, horizon({})))).toBe(false)
    const agent = [{ action: "bash", resource: "*", effect: "deny" as const }]
    expect(withdrawn("bash", horizon({ agent }))).toBe(true)
  })

  test("the Tuning switches and the unattended stance narrow the horizon the way they narrow the verdict", () => {
    expect(withdrawn("write", horizon({ resolved: { surgicalEdits: true } }))).toBe(true)
    expect(withdrawn("edit", horizon({ resolved: { surgicalEdits: true } }))).toBe(false)
    expect(withdrawn("external_directory_write", horizon({ rootType: "goal-oriented" }))).toBe(true)
    expect(withdrawn("external_directory_write", horizon({ rootType: "goal-oriented", mode: "yolo" }))).toBe(false)
  })
})
