import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const TESTS = import.meta.dir

describe("a runner test keeps the harness's nova defaults", () => {
  test("🔴 nova's layers are set through novaLayers or by extending its current layers, never replaced by a bare list", () => {
    const offenders = fs
      .readdirSync(TESTS)
      .filter((file) => file.endsWith(".test.ts"))
      .flatMap((file) => {
        const source = fs.readFileSync(path.join(TESTS, file), "utf8")
        if (!source.includes("fixture/runner-harness")) return []
        return [...source.matchAll(/setLayers\(\s*"nova",\s*\[(?!\s*\.\.\.)/g)].map(
          (match) => `${file}:${source.slice(0, match.index).split("\n").length}`,
        )
      })
    expect(offenders).toEqual([])
  })
})
