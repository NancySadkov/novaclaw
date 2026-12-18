import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const CORE = path.resolve(import.meta.dir, "..")
const SCANNED = ["test", "src"]
const MODULE_SCOPE_SET = /^process\.env(?:\[\s*["']([A-Za-z0-9_]+)["']\s*\]|\.([A-Za-z0-9_]+))\s*=(?!=)/gm

const testFiles = (folder: string): string[] =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : testFiles(full)
    return /\.test\.tsx?$/.test(entry.name) ? [full] : []
  })

const restoredAfterAll = (text: string, key: string): boolean => {
  const start = text.indexOf("afterAll(")
  if (start < 0) return false
  const hook = text.slice(start)
  return new RegExp(`process\\.env(?:\\[\\s*["']${key}["']\\s*\\]|\\.${key})`).test(hook)
}

describe("a test file that sets an environment variable for its whole run puts it back", () => {
  test("every module-scope process.env assignment in a core test file is undone in afterAll", () => {
    const leaks = SCANNED.flatMap((folder) => testFiles(path.join(CORE, folder))).flatMap((file) => {
      const text = fs.readFileSync(file, "utf8")
      return [...text.matchAll(MODULE_SCOPE_SET)]
        .map((match) => match[1] ?? match[2]!)
        .filter((key) => !restoredAfterAll(text, key))
        .map((key) => `${path.relative(CORE, file).replaceAll("\\", "/")}: ${key}`)
    })
    expect(
      leaks,
      "files share one process in a sharded run, so a variable set at module scope and never restored changes every " +
        "later file: set it in beforeAll and restore it in afterAll",
    ).toEqual([])
  })
})
