import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const TOOL_DIR = path.join(import.meta.dir, "../tool")
const PROMPT_FILES = ["agent.ts"].map((f) => path.join(import.meta.dir, f))

const toolNames = (): ReadonlySet<string> => {
  const names = new Set<string>()
  for (const entry of fs.readdirSync(TOOL_DIR)) {
    if (!entry.endsWith(".ts") || entry.endsWith(".test.ts")) continue
    const source = fs.readFileSync(path.join(TOOL_DIR, entry), "utf8")
    const declared = /^export const name = "([a-z][a-z0-9_]*)"/m.exec(source)
    if (declared) names.add(declared[1]!)
  }
  return names
}

describe("tool names in shipped agent prompts", () => {
  test("the derivation itself works — a broken scan would pass every check below", () => {
    const names = toolNames()
    expect(names.size).toBeGreaterThan(8)
    for (const known of ["read", "bash", "glob", "grep", "colleague", "coordination"]) expect(names).toContain(known)
  })

  test("🔴 no prompt names a tool in the wrong case", () => {
    const names = toolNames()
    const offenders: string[] = []
    for (const file of PROMPT_FILES) {
      const source = fs.readFileSync(file, "utf8")
      for (const tool of names) {
        const backticked = new RegExp("\\\\`(" + tool + ")\\\\`", "gi")
        const used = new RegExp("\\buse\\s+(" + tool + ")\\b", "gi")
        for (const pattern of [backticked, used])
          for (const match of source.matchAll(pattern))
            if (match[1] !== tool) offenders.push(`${path.basename(file)}: "${match[0]}" — callable name is "${tool}"`)
      }
    }
    expect(offenders).toEqual([])
  })
})
