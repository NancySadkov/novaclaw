import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { dict as en } from "./en"
import { dict as uiEn } from "@novaclaw/ui/i18n/en"
import { PLURAL_CATEGORIES, pluralGroups } from "./resolve"
import type { PluralGroup } from "@/context/language"


const LEDGER: Record<string, string> = {}

const PACKAGES = resolve(import.meta.dir, "..", "..", "..")

const ROOTS = ["app/src", "ui/src", "session-ui/src"]

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "i18n") continue
      out.push(...sourceFiles(full))
      continue
    }
    if (!/\.tsx?$/.test(entry.name)) continue
    if (/\.test\.tsx?$/.test(entry.name)) continue
    out.push(full)
  }
  return out
}

const GROUPS = [...pluralGroups(en), ...pluralGroups(uiEn)]

const A_REAL_GROUP: PluralGroup = "session.revertDock.summary"

const HARDCODED = GROUPS.flatMap((group) => PLURAL_CATEGORIES.map((category) => `"${group}.${category}"`))

function findSites() {
  const hits: Record<string, string[]> = {}
  let scanned = 0
  for (const root of ROOTS) {
    for (const file of sourceFiles(join(PACKAGES, root))) {
      scanned += 1
      const text = readFileSync(file, "utf8")
      const found = HARDCODED.filter((literal) => text.includes(literal))
      if (found.length === 0) continue
      hits[relative(PACKAGES, file).split(sep).join("/")] = found
    }
  }
  return { hits, scanned }
}

describe("hardcoded plurals", () => {
  test("the scan sees the dictionaries and the tree", () => {
    const { scanned } = findSites()
    expect(GROUPS.length).toBeGreaterThanOrEqual(12)
    expect(GROUPS).toContain(A_REAL_GROUP)
    expect(scanned).toBeGreaterThan(300)
  })

  test("the set of hand-rolled plural sites matches the ledger exactly", () => {
    const found = Object.keys(findSites().hits).sort()
    expect(found).toEqual(Object.keys(LEDGER).sort())
  })
})
