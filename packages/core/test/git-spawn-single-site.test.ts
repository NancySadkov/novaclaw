import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"

const ROOT = path.resolve(import.meta.dir, "..", "..", "..")
const SCOPE = path.join(ROOT, "packages", "novaclaw", "src")

const SPAWN = /ChildProcess\.make\(\s*(?:"git"|gitBinary\(\))/g

export const gitSpawnLines = (source: string): number[] => {
  const clean = stripComments(source)
  const lines: number[] = []
  for (const hit of clean.matchAll(SPAWN)) {
    lines.push(clean.slice(0, hit.index).split("\n").length)
  }
  return lines
}

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(full)
    return entry.isFile() && entry.name.endsWith(".ts") ? [full] : []
  })

const SITES = walk(SCOPE).flatMap((file) =>
  gitSpawnLines(fs.readFileSync(file, "utf8")).map(() => path.relative(ROOT, file).replaceAll("\\", "/")),
)

describe("one git spawn", () => {
  test("the walk reached the real tree, not an empty set", () => {
    expect(walk(SCOPE).length).toBeGreaterThan(200)
    expect(SITES.length).toBeGreaterThan(0)
  })

  test("🔴 `packages/novaclaw/src` opens a git process in exactly ONE place", () => {
    expect(SITES).toEqual(["packages/novaclaw/src/git/index.ts"])
  })

  test("and that one place is inside `Git.spawn`, applying CONFIG_ARGS", () => {
    const source = fs.readFileSync(path.join(SCOPE, "git", "index.ts"), "utf8")
    const line = stripComments(source)
      .split("\n")
      .find((item) => item.includes("ChildProcess.make(gitBinary()"))
    expect(line?.trim()).toBe("ChildProcess.make(gitBinary(), [...CONFIG_ARGS, ...args], {")
  })

  test("the scan bites on a fresh spawn, and not on one described in a comment (negative control)", () => {
    expect(gitSpawnLines('const r = appProcess.run(ChildProcess.make("git", args, {}))')).toEqual([1])
    expect(gitSpawnLines("const r = appProcess.run(ChildProcess.make(gitBinary(), args, {}))")).toEqual([1])
    expect(gitSpawnLines('appProcess.run(\n  ChildProcess.make(\n    "git",\n    args,\n  ),\n)')).toEqual([2])
    expect(gitSpawnLines('// use Git.spawn, not ChildProcess.make("git", args)')).toEqual([])
    expect(gitSpawnLines('/**\n * Never ChildProcess.make("git", args) here.\n */')).toEqual([])
    expect(gitSpawnLines('const u = "https://x/y"\nChildProcess.make("git", a, {})')).toEqual([2])
  })
})
