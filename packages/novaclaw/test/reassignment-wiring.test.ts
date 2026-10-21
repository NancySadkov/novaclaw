import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const GRAPH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "server",
  "routes",
  "instance",
  "httpapi",
  "server.ts",
)
const source = readFileSync(GRAPH, "utf8")

describe("the instance graph carries the reassignment delivery", () => {
  test("the node is in the list, not merely imported", () => {
    expect(source).toContain("AgentReassignment.node,")
  })

  test("it sits with the other session-side nodes it needs", () => {
    const projector = source.indexOf("SessionProjector.node,")
    const reassignment = source.indexOf("AgentReassignment.node,")
    expect(projector).toBeGreaterThan(-1)
    expect(reassignment).toBeGreaterThan(projector)
  })

  test("NEGATIVE CONTROL: the reader is looking at the real graph", () => {
    expect(source).toContain("SessionProjector.node,")
    expect(source).not.toContain("AgentReassignment.nosuchnode")
  })
})
