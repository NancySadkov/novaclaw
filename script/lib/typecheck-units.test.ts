import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { TYPECHECK_PREFIX, typecheckUnits, workspacePackageDirs } from "./typecheck-units"


const ROOT = join(import.meta.dir, "..", "..")

type Manifest = {
  readonly scripts?: { readonly typecheck?: string }
  readonly workspaces?: { readonly packages?: readonly string[] }
}
const readManifest = (file: string): Manifest => JSON.parse(readFileSync(file, "utf8")) as Manifest

function packagesDeclaringTypecheck(root: string): Set<string> {
  const patterns = readManifest(join(root, "package.json")).workspaces?.packages ?? []
  const found = new Set<string>()
  for (const pattern of patterns)
    for (const file of new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root, onlyFiles: true })) {
      const dir = dirname(file).replaceAll("\\", "/")
      if (dir.includes("node_modules")) continue
      if (typeof readManifest(join(root, file)).scripts?.typecheck === "string") found.add(dir)
    }
  return found
}

const fixtures: string[] = []
function fixtureRepo(packages: Record<string, string | null>, rootFields: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "typecheck-units-"))
  fixtures.push(root)
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "fixture-root", workspaces: { packages: ["packages/*"] }, ...rootFields }),
  )
  for (const [dir, script] of Object.entries(packages)) {
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(
      join(root, dir, "package.json"),
      JSON.stringify({
        name: `@fixture/${dir.split("/").pop()}`,
        ...(script === null ? {} : { scripts: { typecheck: script } }),
      }),
    )
  }
  return root
}
afterAll(() => {
  for (const dir of fixtures) rmSync(dir, { recursive: true, force: true })
})

describe("typecheck run units", () => {
  test("covers every workspace package that declares a typecheck script", () => {
    const expected = packagesDeclaringTypecheck(ROOT)
    expect([...new Set(typecheckUnits(ROOT).map((unit) => unit.dir))].sort()).toEqual([...expected].sort())
    expect(expected.size).toBeGreaterThanOrEqual(16)
  })

  test("includes packages/script, which declared no typecheck script until 2026-07-28", () => {
    expect(typecheckUnits(ROOT).map((unit) => unit.dir)).toContain("packages/script")
  })

  test("includes the repo-root script/ — the harness that runs this very gate", () => {
    const units = typecheckUnits(ROOT)
    expect(units.map((unit) => unit.dir)).toContain("script")
    expect(units.find((unit) => unit.dir === "script")?.name).toBe(`${TYPECHECK_PREFIX}repo-script`)
  })

  test("never recurses into the repo-root safe typecheck facade", () => {
    expect(readManifest(join(ROOT, "package.json")).scripts?.typecheck).toBe(
      "bun run script/test.ts --only=typecheck",
    )
    for (const unit of typecheckUnits(ROOT)) {
      expect(unit.dir).not.toBe("")
      expect(unit.dir).not.toBe(".")
      expect(unit.script).not.toContain("script/test.ts")
    }
  })

  test("names every unit uniquely and under one prefix", () => {
    const names = typecheckUnits(ROOT).map((unit) => unit.name)
    expect(names.every((name) => name.startsWith(TYPECHECK_PREFIX))).toBe(true)
    expect(new Set(names).size).toBe(names.length)
  })

  test("runs the memory heavyweight last", () => {
    expect(typecheckUnits(ROOT).at(-1)?.name).toBe(`${TYPECHECK_PREFIX}novaclaw`)
  })

  test("carries each package's own typecheck command rather than assuming one", () => {
    const scripts = new Map(typecheckUnits(ROOT).map((unit) => [unit.dir, unit.script]))
    expect(scripts.get("packages/app")).toBe("bun ../../script/tsgo.ts -b")
    expect(scripts.get("packages/desktop")).toBe(
      "bun ../../script/tsgo.ts -b && bun ../../script/tsgo.ts --noEmit -p tsconfig.test.json",
    )
    expect(scripts.get("packages/core")).toBe(
      "bun ../../script/tsgo.ts -b && bun ../../script/tsgo.ts -p tsconfig.smoke.json",
    )
    expect(new Set([...scripts.values()]).size, "every package typechecks with the same command").toBeGreaterThan(1)
  })
})

describe("the guard actually bites", () => {
  test("a package that declares a typecheck script becomes a unit", () => {
    const root = fixtureRepo({ "packages/alpha": "tsgo --noEmit" })
    expect(typecheckUnits(root).map((unit) => unit.dir)).toEqual(["packages/alpha"])
  })

  test("a package that declares none does not", () => {
    const root = fixtureRepo({ "packages/alpha": "tsgo --noEmit", "packages/beta": null })
    expect(typecheckUnits(root).map((unit) => unit.dir)).toEqual(["packages/alpha"])
  })

  test("a package added after the fact appears without editing any list", () => {
    const root = fixtureRepo({ "packages/alpha": "tsgo --noEmit" })
    mkdirSync(join(root, "packages/gamma"))
    writeFileSync(
      join(root, "packages/gamma/package.json"),
      JSON.stringify({ name: "@fixture/gamma", scripts: { typecheck: "tsgo --noEmit" } }),
    )
    expect(typecheckUnits(root).map((unit) => unit.dir)).toEqual(["packages/alpha", "packages/gamma"])
  })

  test("a directory without a manifest is not mistaken for a package", () => {
    const root = fixtureRepo({ "packages/alpha": "tsgo --noEmit" })
    mkdirSync(join(root, "packages/not-a-package"))
    expect(typecheckUnits(root).map((unit) => unit.dir)).toEqual(["packages/alpha"])
  })

  test("an empty typecheck script is not coverage", () => {
    const root = fixtureRepo({ "packages/alpha": "   " })
    expect(typecheckUnits(root)).toEqual([])
  })

  test("a workspace glob it cannot expand is a THROW, not a silent skip", () => {
    const root = fixtureRepo({ "packages/alpha": "tsgo --noEmit" }, { workspaces: { packages: ["libs/**"] } })
    expect(() => typecheckUnits(root)).toThrow(/unsupported workspace pattern/)
  })

  test("a workspace with no packages at all is a THROW", () => {
    const root = fixtureRepo({}, { workspaces: { packages: [] } })
    expect(() => typecheckUnits(root)).toThrow(/declares no workspace packages/)
  })

  test("two packages whose run-unit names would collide is a THROW", () => {
    const root = mkdtempSync(join(tmpdir(), "typecheck-units-"))
    fixtures.push(root)
    writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["packages/*"] } }))
    for (const [dir, name] of [
      ["packages/one", "@a/dup"],
      ["packages/two", "@b/dup"],
    ]) {
      mkdirSync(join(root, dir!), { recursive: true })
      writeFileSync(join(root, dir!, "package.json"), JSON.stringify({ name, scripts: { typecheck: "tsgo" } }))
    }
    expect(() => typecheckUnits(root)).toThrow(/resolve to the run-unit name/)
  })

  test("a nameless package that declares a typecheck script is a THROW", () => {
    const root = mkdtempSync(join(tmpdir(), "typecheck-units-"))
    fixtures.push(root)
    writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["packages/*"] } }))
    mkdirSync(join(root, "packages/anon"), { recursive: true })
    writeFileSync(join(root, "packages/anon/package.json"), JSON.stringify({ scripts: { typecheck: "tsgo" } }))
    expect(() => typecheckUnits(root)).toThrow(/no name/)
  })

  test("workspacePackageDirs honours a literal (non-glob) pattern", () => {
    const root = fixtureRepo(
      { "packages/alpha": "tsgo --noEmit", "packages/sdk/js": "tsgo --noEmit" },
      {
        workspaces: { packages: ["packages/*", "packages/sdk/js"] },
      },
    )
    expect(workspacePackageDirs(root)).toContain("packages/sdk/js")
    expect(typecheckUnits(root).map((unit) => unit.dir)).toEqual(["packages/alpha", "packages/sdk/js"])
  })
})
