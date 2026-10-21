import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const SRC = path.join(import.meta.dir, "..", "src")

const sourcesUnder = (dir: string): string[] => {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourcesUnder(full))
    else if (entry.name.endsWith(".ts") && !entry.name.includes(".test.")) out.push(full)
  }
  return out
}

describe("the colleague bound and the community path", () => {
  const community = sourcesUnder(path.join(SRC, "community"))

  test("🔴 the scan sees real files — this is not vacuously green", () => {
    expect(community.length).toBeGreaterThan(5)
  })

  test("🔴 no community module reaches ColleagueHandoff or the loop bound", () => {
    const offenders = community.filter((file) => {
      const source = fs.readFileSync(file, "utf8")
      return source.includes("ColleagueHandoff") || source.includes("ColleagueBound")
    })
    expect(offenders.map((file) => path.basename(file))).toEqual([])
  })

  test("⚠️ …and the bound itself stays inside the session layer", () => {
    const outside = sourcesUnder(SRC)
      .filter((file) => !file.includes(`${path.sep}session${path.sep}`))
      .filter((file) => fs.readFileSync(file, "utf8").includes("ColleagueBound."))
    expect(outside.map((file) => path.basename(file))).toEqual([])
  })
})
