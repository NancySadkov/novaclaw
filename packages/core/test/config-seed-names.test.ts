import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
const FILENAME = "novaclaw.json"
import { stripComments } from "./lib/source-scan"

const SRC = path.resolve(import.meta.dir, "..", "src")


const nameLists = (() => {
  const found: { file: string; names: string[] }[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue
      const source = stripComments(fs.readFileSync(full, "utf8"))
      for (const match of source.matchAll(/const\s+\w*NAMES\s*=\s*\[([^\]]*)\]/g)) {
        const names = [...match[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)
        if (names.some((name) => name.endsWith(".json") || name.endsWith(".jsonc")))
          found.push({ file: path.relative(SRC, full).split(path.sep).join("/"), names })
      }
    }
  }
  walk(SRC)
  return found
})()

describe("first-boot seeds and the project filename", () => {
  test("the scan is real — it finds the seed name lists we know are there", () => {
    expect(nameLists.length).toBeGreaterThanOrEqual(7)
    expect(nameLists.map((entry) => entry.file)).toContain("catalog-seed.ts")
    expect(nameLists.every((entry) => entry.names.includes("novaclaw.jsonc"))).toBe(true)
  })

  test("🔴 no seed reads the PROJECT filename", () => {
    const offenders = nameLists.filter((entry) => entry.names.includes(FILENAME)).map((entry) => entry.file)
    expect(
      offenders,
      `${FILENAME} is ProjectFile.FILENAME — untrusted, narrow-only input that travels inside cloned repositories. A seed that reads it lets one filename mean two different trust levels.`,
    ).toEqual([])
  })
})
