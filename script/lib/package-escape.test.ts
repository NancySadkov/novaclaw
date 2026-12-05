import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { escapes, packageRootOf, scan, testFiles } from "./package-escape"
import {
  guardTests,
  mergeShards,
  NOT_GUARDS,
  PACKAGES,
  scanRoots,
  selectUnits,
  shardGroup,
  withGuards,
  type Pkg,
} from "./run-units"

const ROOT = join(import.meta.dir, "..", "..")

const flagged = (source: string, file = "packages/core/test/x.test.ts", exists = () => true) =>
  escapes(source, file, packageRootOf(ROOT, file), exists).map((escape) => escape.target)

describe("the scanner names a test that reads outside its own package", () => {
  test("a repo root resolved from the test's own directory", () => {
    expect(flagged(`const ROOT = path.resolve(import.meta.dir, "..", "..", "..")`)).toEqual(["."])
    expect(flagged(`const root = path.resolve(import.meta.dir, "../../..")`)).toEqual(["."])
  })

  test("a root reached through a chain of named directories", () => {
    const source = [
      `const HERE = import.meta.dir`,
      `const CORE = resolve(HERE, "..")`,
      `const SIBLING = join(CORE, "..", "app", "src")`,
    ].join("\n")
    expect(flagged(source)).toEqual(["packages/app/src"])
  })

  test("a URL relative to the module, and a table of relative paths", () => {
    expect(
      flagged(
        `readFileSync(new URL("../../../core/src/peers.ts", import.meta.url))`,
        "packages/novaclaw/test/server/x.test.ts",
      ),
    ).toEqual(["packages/core/src/peers.ts"])
    expect(
      flagged(`  ["desktop server.ts", "../../../desktop/src/main/server.ts"],`, "packages/novaclaw/src/cli/x.test.ts"),
    ).toEqual(["packages/desktop/src/main/server.ts"])
  })

  test("asking git for the top level", () => {
    expect(flagged(`execFileSync("git", ["rev-parse", "--show-toplevel"])`)).toEqual(["."])
  })

  test("not its own package, an import, or a hostile path it only asserts on", () => {
    expect(flagged(`const FIXTURES = path.join(import.meta.dir, "..", "fixtures")`)).toEqual([])
    expect(
      flagged(
        `import { mintIdentity } from "../../../core/test/lib/community"`,
        "packages/novaclaw/test/server/x.test.ts",
      ),
    ).toEqual([])
    expect(
      flagged(`expect(isValidId("../../etc/passwd")).toBe(false)`, "packages/core/src/x.test.ts", () => false),
    ).toEqual([])
  })
})

describe("the guards are found in the real tree, not listed by hand", () => {
  const guards = guardTests(ROOT)

  test("the instances that shipped red are guards", () => {
    expect(guards).toContain("packages/app/src/retired-project-noun-ledger.test.ts")
    expect(guards).toContain("packages/app/src/upstream-attribution-boundary.test.ts")
    expect(guards).toContain("packages/sdk/js/test/generated-drift.test.ts")
    expect(guards).toContain("script/lib/package-escape.test.ts")
    expect(guards.length, "the scan found almost nothing — it is measuring nothing").toBeGreaterThan(50)
  })

  test("every exemption still names a file the scanner flags, so none outlives its reason", () => {
    const dirs = [...new Set(PACKAGES.map((unit) => unit.dir))]
    const found = scan(ROOT, dirs)
    expect(Object.keys(NOT_GUARDS).filter((file) => !found.has(file))).toEqual([])
    expect(guards.filter((file) => NOT_GUARDS[file] !== undefined)).toEqual([])
  })
})

describe("the composed table runs every guard once, beside every slice", () => {
  const guards = guardTests(ROOT)
  const units = withGuards(PACKAGES, guards, ROOT)
  const guardUnits = units.filter((unit) => unit.everySlice)
  const runBy = (unit: Pkg) =>
    scanRoots(unit)
      .filter((root) => /\.test\.tsx?$/.test(root))
      .map((root) => `${unit.dir}/${root}`)

  test("each guard runs in exactly one guard unit and is excluded from its home unit", () => {
    const counts = new Map<string, number>()
    for (const unit of guardUnits) for (const file of runBy(unit)) counts.set(file, (counts.get(file) ?? 0) + 1)
    expect(guards.filter((file) => counts.get(file) !== 1)).toEqual([])
    const excluded = new Set(units.flatMap((unit) => (unit.exclude ?? []).map((file) => `${unit.dir}/${file}`)))
    const stillHome = guards.filter((file) =>
      units.some(
        (unit) =>
          !unit.everySlice &&
          !excluded.has(file) &&
          file.startsWith(`${unit.dir}/`) &&
          scanRoots(unit).some((root) => root === "" || file.slice(unit.dir.length + 1).startsWith(`${root}/`)),
      ),
    )
    expect(stillHome).toEqual([])
  })

  test("no test file is lost from the table", () => {
    const lost = testFiles(ROOT, [...new Set(PACKAGES.map((unit) => unit.dir))]).filter((file) => {
      if (guards.includes(file)) return false
      return !units.some((unit) => {
        if (unit.everySlice || !file.startsWith(`${unit.dir}/`)) return false
        const relative = file.slice(unit.dir.length + 1)
        return scanRoots(unit).some((root) => root === "" || relative === root || relative.startsWith(`${root}/`))
      })
    })
    expect(lost).toEqual([])
  })

  test("the guards ride along with --only=typecheck, with any one unit, and with the default run", () => {
    const names = (only?: string) => selectUnits(units, { only, full: false }).selected.map((unit) => unit.name)
    const guardNames = guardUnits.map((unit) => unit.name)
    expect(guardNames.length).toBeGreaterThan(0)
    expect(names("typecheck")).toEqual(guardNames)
    expect(names("llm")).toEqual(["llm", ...guardNames])
    for (const name of guardNames) expect(names()).toContain(name)
  })

  test("a package's guard shards are one row in the count and skip ledgers", () => {
    const row = (name: string, testCount: number | undefined) => ({ name, ok: true, skipped: 0, testCount })
    expect(mergeShards([row("guards:core 1/4", 3), row("guards:core 2/4", 4), row("core", 9)])).toEqual([
      row("guards:core", 7),
      row("core", 9),
    ])
    expect(mergeShards([row("guards:core 1/4", 3), row("guards:core 2/4", undefined)])).toEqual([
      row("guards:core", undefined),
    ])
    expect(shardGroup("novaclaw test/cli/run/run-process.test.ts")).toBe("novaclaw test/cli/run/run-process.test.ts")
  })

  test("a unit name nobody has is still refused, though the guards ran", () => {
    expect(selectUnits(units, { only: "no-such-unit", full: false }).named).toBe(0)
    expect(selectUnits(units, { only: "schema", full: false }).named).toBe(1)
  })
})
