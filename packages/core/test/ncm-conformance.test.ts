import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { expandFile } from "../src/ncm"

const vendorTests = path.join(import.meta.dir, "..", "vendor", "ncm", "tests")
const casesDir = path.join(vendorTests, "cases")
const expectedDir = path.join(vendorTests, "expected")
const caseNames = readdirSync(casesDir)
  .filter((name) => name.endsWith(".c"))
  .map((name) => name.slice(0, -2))
  .sort()

const normalizeLineMarkers = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/^#line ([0-9]+) ".*[/\\]([^/\\]*)"/, '#line $1 "$2"'))
    .join("\n")

const files = {
  exists: (file: string) => existsSync(file),
  read: (file: string) => (existsSync(file) ? readFileSync(file, "latin1") : undefined),
}

describe("ncm conformance with the vendored C reference", () => {
  test("all golden cases are present", () => {
    expect(caseNames.length).toBe(13)
  })

  for (const caseName of caseNames) {
    test(caseName, async () => {
      const casePath = path.join(casesDir, `${caseName}.c`).replaceAll("\\", "/")
      const result = await expandFile(casePath, { lineNumbers: true, files })
      if (!result.ok) throw new Error(`${result.error.message} at ${result.error.file}:${result.error.row}`)
      const expected = readFileSync(path.join(expectedDir, `${caseName}.out`), "latin1")
      expect(normalizeLineMarkers(result.text)).toBe(expected)
    })
  }
})
