import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"

const SRC = resolve(import.meta.dir, "..", "src")
const IMPORT_FROM_EPOCH = /from\s+["'][^"']*context-epoch["']/
const ALLOWED = new Set([join("session", "context-manager.ts"), join("session", "context-epoch.ts")])

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "migrations") continue
      sourceFiles(full, acc)
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) acc.push(full)
  }
  return acc
}

describe("context has exactly one seam", () => {
  test("only ContextManager imports the context epoch", () => {
    const offenders: string[] = []
    for (const file of sourceFiles(SRC)) {
      const source = readFileSync(file, "utf8")
      if (!IMPORT_FROM_EPOCH.test(source)) continue
      const rel = relative(SRC, file)
      if (!ALLOWED.has(rel)) offenders.push(rel.replaceAll("\\", "/"))
    }
    expect(
      offenders,
      "these files reach context through the storage module instead of ContextManager — route them through `session/context-manager.ts`",
    ).toEqual([])
  })
})
