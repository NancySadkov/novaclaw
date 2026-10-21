import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const source = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "src",
    "server",
    "routes",
    "instance",
    "httpapi",
    "server.ts",
  ),
  "utf8",
)

describe("the instance graph carries the removal retirement", () => {
  test("the node is in the list, not merely imported", () => {
    expect(source).toContain("AgentRemoval.node,")
  })

  test("it is imported from the module that owns the rule", () => {
    expect(source).toContain('from "@novaclaw/core/agent/removal"')
  })

  test("it sits beside the reassignment node — both are config-door listeners", () => {
    const removal = source.indexOf("AgentRemoval.node,")
    const reassignment = source.indexOf("AgentReassignment.node,")
    expect(removal).toBeGreaterThan(0)
    expect(reassignment).toBeGreaterThan(0)
    expect(Math.abs(source.slice(0, removal).split("\n").length - source.slice(0, reassignment).split("\n").length)).
      toBeLessThan(12)
  })
})
