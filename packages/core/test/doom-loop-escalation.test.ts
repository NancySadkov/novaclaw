import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { stripComments } from "./lib/source-scan"

const source = stripComments(readFileSync(join(import.meta.dir, "../src/session/runner/llm.ts"), "utf8"))

const branches = () => {
  const start = source.indexOf("detectDoomLoop(callsSinceLastUser)")
  expect(start).toBeGreaterThan(-1)
  const end = source.indexOf("if (qualityOn)", start)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

describe("a sustained loop reaches the stuck counter", () => {
  test("both repeated-tool branches deliver a nudge (which is what claim counts)", () => {
    const block = branches()
    expect(block).toContain("detectDoomLoop(callsSinceLastUser)")
    expect(block).toContain("detectFailureStreak(callsSinceLastUser)")
    expect(block.match(/deliverNudges\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
  })

  test("neither branch gates its delivery behind a per-drain latch", () => {
    const block = branches()
    expect(block).not.toContain("nudged.has(")
    expect(block).not.toContain("nudged.add(")
    expect(block).not.toContain("nudgedTargets")
  })
})
