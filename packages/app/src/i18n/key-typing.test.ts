import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"


const BYPASS_PATTERNS = [/\bdynamicKey\s*\(/, /as\s+Parameters<typeof\s+language\.t>/, /as\s+TranslationKey\b/]

const LEDGER: Record<string, string> = {

  "apps/builtins.tsx": "app-registry Translate bridge; manifest labels are open by design",
  "apps/manifest-apps.ts": "app-registry Translate bridge; manifest labels are open by design",
}

const SRC = resolve(import.meta.dir, "..")

const DECLARATION = join("context", "language.tsx")

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue
      out.push(...sourceFiles(full))
      continue
    }
    if (/\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

function isComment(line: string) {
  const trimmed = line.trimStart()
  return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")
}

function findBypasses() {
  const hits: Record<string, string[]> = {}
  for (const file of sourceFiles(SRC)) {
    const rel = relative(SRC, file)
    if (rel === DECLARATION) continue
    if (rel === relative(SRC, import.meta.path)) continue
    const lines = readFileSync(file, "utf8").split("\n")
    for (const [index, line] of lines.entries()) {
      if (isComment(line)) continue
      if (!BYPASS_PATTERNS.some((pattern) => pattern.test(line))) continue
      const key = rel.split(sep).join("/")
      ;(hits[key] ??= []).push(`${index + 1}: ${line.trim()}`)
    }
  }
  return hits
}

const declarationLines = () =>
  readFileSync(join(SRC, DECLARATION), "utf8")
    .split("\n")
    .map((line) => line.trimEnd())

describe("i18n key-check ratchet", () => {
  test("the set of unchecked-key sites matches the ledger exactly", () => {
    const found = Object.keys(findBypasses()).sort()
    const pinned = Object.keys(LEDGER).sort()
    expect(found).toEqual(pinned)
  })

  test("`dynamicKey` is the only named hatch, declared once beside the translator", () => {
    const lines = declarationLines()
    expect(lines.filter((line) => line.startsWith("export function dynamicKey("))).toHaveLength(1)
  })

  test("the translator is key-typed, not `key: string`", () => {
    const lines = declarationLines()
    expect(lines).toContain("export type TranslationKey = keyof Dictionary")
    expect(lines).toContain("export type Translator = (key: TranslationKey, params?: TranslationParams) => string")
  })
})
