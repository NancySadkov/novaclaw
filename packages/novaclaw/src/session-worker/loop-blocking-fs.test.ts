import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"

const WORKER_ROOT = import.meta.dir
const RUNNER_ROOT = join(import.meta.dir, "..", "..", "..", "core", "src", "session", "runner")

const SYNCHRONOUS_FS =
  /\b(?:writeFileSync|readFileSync|appendFileSync|mkdirSync|ensureSync|rmSync|existsSync|statSync|readdirSync)\s*\(/

const KNOWN: ReadonlyArray<string> = [
  "session-worker/scratch-folder.ts",
  "session-worker/stall-watch.ts",
  "runner/task-constraint.ts",
  "runner/strict.ts",
]

const sources = (root: string, prefix: string): ReadonlyArray<{ label: string; path: string }> => {
  const found: Array<{ label: string; path: string }> = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) found.push(...sources(full, `${prefix}${entry.name}/`))
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
      found.push({ label: `${prefix}${entry.name}`, path: full })
  }
  return found
}

const all = [...sources(WORKER_ROOT, "session-worker/"), ...sources(RUNNER_ROOT, "runner/")]
const synchronous = all.filter((file) => SYNCHRONOUS_FS.test(readFileSync(file.path, "utf8")))
const unreported = synchronous.filter((file) => !KNOWN.includes(file.label)).map((file) => file.label)

describe("the worker's loop does no synchronous file I/O", () => {
  test("🔴 only the named exceptions remain, and no new one may appear", () => {
    expect(unreported).toEqual([])
  })

  test("the named exceptions are still real, so the list cannot outlive them silently", () => {
    const labels = synchronous.map((file) => file.label)
    for (const label of KNOWN) expect({ label, stillSynchronous: labels.includes(label) }).toEqual({ label, stillSynchronous: true })
  })

  test("CONTROL — the walk really is reading these trees", () => {
    expect(all.length).toBeGreaterThan(10)
    expect(synchronous.length).toBeGreaterThanOrEqual(KNOWN.length)
  })
})
