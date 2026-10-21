import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "@novaclaw/core/test/source-scan"

const ROOT = path.resolve(import.meta.dir, "..")

const read = (file: string) => stripComments(fs.readFileSync(path.join(ROOT, file), "utf8"))

const importers = (() => {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(rel)
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        const source = read(rel)
        if (/from\s+"(?:@\/|\.{1,2}\/)permission"/.test(source)) found.push(rel)
      }
    }
  }
  walk("src")
  return found.sort()
})()

const spent = new Set(
  importers
    .filter((file) => file !== "src/agent/agent.ts")
    .flatMap((file) => [...read(file).matchAll(/evaluate\(\s*"([a-zA-Z_.\-]+)"/g)].map((match) => match[1]!)),
)

describe("the legacy permission island", () => {
  test("the scan is real — it finds the island and its importers", () => {
    expect(fs.existsSync(path.join(ROOT, "src/permission/index.ts"))).toBe(true)
    expect(importers.length).toBeGreaterThan(0)
    expect(importers).toContain("src/agent/agent.ts")
  })

  test("🔴 exactly two files touch it: the one that BUILDS and the one that SPENDS", () => {
    expect(
      importers,
      "a third reader of the legacy ruleset — either it wants the live gate (core/src/permission.ts), " +
        "or this island grew a consumer and its comment, agent.ts's seam note and this test all need updating",
    ).toEqual(["src/agent/agent.ts", "src/tool/truncate.ts"])
  })

  test("🔴 the ruleset answers exactly one action", () => {
    expect([...spent].sort(), "the island's spent actions changed").toEqual(["task"])
  })
})
