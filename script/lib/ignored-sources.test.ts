import { describe, expect, test } from "bun:test"
import { readdirSync, statSync } from "node:fs"
import path from "node:path"

const repo = path.resolve(import.meta.dir, "..", "..")

const SCRIPT_FILE = /\.(ts|mts|mjs|js|bat|cmd|ps1|sh)$/

const scriptDirectories = () => {
  const out = [path.join(repo, "script")]
  for (const name of readdirSync(path.join(repo, "packages"))) {
    for (const sub of ["script", "scripts"]) {
      const candidate = path.join(repo, "packages", name, sub)
      try {
        if (statSync(candidate).isDirectory()) out.push(candidate)
      } catch {}
    }
  }
  return out
}

const filesUnder = (directory: string): string[] => {
  const out: string[] = []
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (name === "node_modules" || name === "fixtures") continue
      out.push(...filesUnder(full))
    } else if (SCRIPT_FILE.test(name)) out.push(full)
  }
  return out
}

describe("no build or tooling script is silently dropped by .gitignore", () => {
  test("🔴 every script file on disk under script/ and packages/*/script(s)/ is one git would track", () => {
    const files = scriptDirectories().flatMap(filesUnder)
    expect(files.length, "the scan must find the scripts").toBeGreaterThan(20)
    const relative = files.map((file) => path.relative(repo, file).split(path.sep).join("/"))
    const result = Bun.spawnSync(["git", "check-ignore", "--stdin", "--no-index"], {
      cwd: repo,
      stdin: new TextEncoder().encode(relative.join("\n") + "\n"),
    })
    const ignored = result.stdout.toString().split("\n").filter((line) => line.trim() !== "")
    expect(
      ignored,
      "These scripts exist on disk but .gitignore hides them, so a commit, a source archive and a fresh clone all lose them. Narrow the ignore rule rather than adding a negation.",
    ).toEqual([])
  })
})
