import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"


const CORE = path.resolve(import.meta.dir, "..")

const SUITE_DEFAULT_MS = 15_000

const LEDGER: Readonly<Record<string, number>> = {
  "test/npm.test.ts": 60_000,
  "test/repository-cache.test.ts": 60_000,
}

const SELF = path
  .relative(CORE, import.meta.path)
  .split(path.sep)
  .join("/")

const SKIP_DIRS = new Set(["node_modules", "dist", "out", "build", "coverage", "gen", ".git", ".turbo", ".vite"])

const DECLARATION = /\bconst\s+BUDGET_MS\s*=\s*([0-9][0-9_]*)\b/g
const INTEGER_LITERAL = /\b[0-9][0-9_]*\b/g

function testFiles(dir: string, out: { name: string; text: string }[] = []): { name: string; text: string }[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) testFiles(full, out)
      continue
    }
    if (!entry.isFile() || !/\.[cm]?tsx?$/.test(entry.name)) continue
    const name = path.relative(CORE, full).split(path.sep).join("/")
    if (name === SELF) continue
    out.push({ name, text: stripComments(fs.readFileSync(full, "utf8")) })
  }
  return out
}

const files = testFiles(path.join(CORE, "test"))

const declarations = new Map<string, number[]>()
for (const file of files) {
  const found = [...file.text.matchAll(DECLARATION)].map((match) => Number(match[1].replaceAll("_", "")))
  if (found.length > 0) declarations.set(file.name, found)
}

describe("per-test budget ledger", () => {
  test("the suite found files to read", () => {
    expect(files.length).toBeGreaterThan(50)
  })

  test("exactly the ledgered files declare a per-test budget", () => {
    expect([...declarations.keys()].toSorted()).toEqual(Object.keys(LEDGER).toSorted())
  })

  test("no budget exceeds its pin", () => {
    for (const [name, values] of declarations) {
      const pin = LEDGER[name]
      expect(values).toHaveLength(1)
      if (values[0] > pin)
        throw new Error(
          `${name} declares BUDGET_MS = ${values[0]}, above its shrink-only pin of ${pin}.\n` +
            `Raising a per-test timeout is how a real race gets papered over. If the work honestly\n` +
            `costs more, say what measured it — in the file's header and in this table — and shrink\n` +
            `the number back once the cost comes down.`,
        )
    }
  })

  test("a ledgered file smuggles no larger number past its constant", () => {
    for (const name of Object.keys(LEDGER)) {
      const file = files.find((candidate) => candidate.name === name)
      expect(file, `${name} is ledgered but was not found on disk`).toBeDefined()
      const declared = declarations.get(name)?.[0]
      const offenders = [...file!.text.matchAll(INTEGER_LITERAL)]
        .map((match) => Number(match[0].replaceAll("_", "")))
        .filter((value) => value > SUITE_DEFAULT_MS && value !== declared)
      expect({ name, offenders }).toEqual({ name, offenders: [] })
    }
  })
})
