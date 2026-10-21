import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

import { InstallationVersion } from "../src/installation/version"
import { VERSION } from "../src/installation/version.gen"


const ROOT = path.join(import.meta.dir, "..", "..", "..")

const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"))

const canonicalRaw: unknown = readJson("package.json").version
const canonical = typeof canonicalRaw === "string" ? canonicalRaw : ""

const workspacePackages = (() => {
  const dirs = fs
    .readdirSync(path.join(ROOT, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `packages/${entry.name}`)
  const all = [...dirs.filter((dir) => dir !== "packages/sdk"), "packages/sdk/js"]
  return all.filter((dir) => fs.existsSync(path.join(ROOT, dir, "package.json")))
})()

describe("version single source of truth", () => {
  test("the root package.json carries a real version", () => {
    expect(typeof canonicalRaw).toBe("string")
    expect(canonical).toMatch(/^\d+\.\d+\.\d+/)
  })

  test("the sweep actually found the workspace packages", () => {
    expect(workspacePackages.length).toBeGreaterThan(10)
    expect(workspacePackages).toContain("packages/desktop")
    expect(workspacePackages).toContain("packages/sdk/js")
  })

  test("the generated runtime constant matches the canonical version", () => {
    expect(VERSION).toBe(canonical)
  })

  test("InstallationVersion is the canonical version, never a missing-define fallback", () => {
    expect(InstallationVersion).toBe(canonical)
    expect(InstallationVersion).not.toBe("local")
    expect(InstallationVersion).not.toBe("")
  })

  test("packages/desktop is the ONLY package with its own version, and it is in sync", () => {
    expect(readJson("packages/desktop/package.json").version).toBe(canonical)

    const offenders = workspacePackages
      .filter((dir) => dir !== "packages/desktop")
      .filter((dir) => readJson(`${dir}/package.json`).version !== undefined)
    expect(offenders).toEqual([])
  })

  test("no source file hardcodes the current version as a literal", () => {
    const literal = `"${canonical}"`
    const searched: string[] = []
    const offenders: string[] = []

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "out") continue
          walk(full)
          continue
        }
        if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue
        if (entry.name === "version.gen.ts") continue
        searched.push(full)
        if (fs.readFileSync(full, "utf8").includes(literal)) offenders.push(path.relative(ROOT, full))
      }
    }
    walk(path.join(ROOT, "packages", "core", "src"))
    walk(path.join(ROOT, "packages", "app", "src"))

    expect(searched.length).toBeGreaterThan(100)
    expect(offenders).toEqual([])
  })
})
