import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const ENTRIES = ["src/index.ts", "src/session-worker-node.ts"]

test("🔴 no long-lived entry runs inside a top-level await: Bun's await loop is where workers froze", () => {
  for (const entry of ENTRIES) {
    const text = readFileSync(path.join(import.meta.dir, "..", entry), "utf8")
    const topLevel = text.split("\n").filter((line) => /^(?:if \(.*\)\s*)?await\b/.test(line))
    expect({ entry, topLevel }).toEqual({ entry, topLevel: [] })
  }
})
