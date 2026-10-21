import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"


const PACKAGES_DIR = resolve(import.meta.dir, "..", "..")
const SELF = resolve(import.meta.dir, "plan-citation-ledger.test.ts")

const PATH_CITATION = /\btodo\/[A-Za-z0-9._-]+\.md/g

const ID_CITATION = /\b(?:RF-\d{2}-\d+[a-z]?|UX-\d{2})\b/g

const LEDGER: Record<string, { paths: number; ids: number }> = {
  app: { paths: 0, ids: 0 },
  core: { paths: 0, ids: 0 },
  desktop: { paths: 0, ids: 0 },
  dht: { paths: 0, ids: 0 },
  "effect-drizzle-sqlite": { paths: 0, ids: 0 },
  host: { paths: 0, ids: 0 },
  "http-recorder": { paths: 0, ids: 0 },
  llm: { paths: 0, ids: 0 },
  novaclaw: { paths: 0, ids: 0 },
  plugin: { paths: 0, ids: 0 },
  protocol: { paths: 0, ids: 0 },
  schema: { paths: 0, ids: 0 },
  script: { paths: 0, ids: 0 },
  server: { paths: 0, ids: 0 },
  "session-ui": { paths: 0, ids: 0 },
  ui: { paths: 0, ids: 0 },
  watchdog: { paths: 0, ids: 0 },
}

function sourceFiles(dir: string, acc: string[] = []): string[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return acc
  }
  for (const entry of entries) {
    if (entry === "node_modules" || entry === "dist" || entry === "out" || entry === ".ts-dist") continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) sourceFiles(full, acc)
    else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) acc.push(full)
  }
  return acc
}

function scan(): { counts: Record<string, { paths: number; ids: number }>; sites: string[]; files: number } {
  const counts: Record<string, { paths: number; ids: number }> = {}
  const sites: string[] = []
  let files = 0
  for (const pkg of readdirSync(PACKAGES_DIR)) {
    const src = join(PACKAGES_DIR, pkg, "src")
    let isDir = false
    try {
      isDir = statSync(src).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir) continue
    counts[pkg] = { paths: 0, ids: 0 }
    for (const root of ["src", "test", "script"])
      for (const file of sourceFiles(join(PACKAGES_DIR, pkg, root))) {
        if (file === SELF) continue
        files++
        const text = readFileSync(file, "utf8")
        const paths = (text.match(PATH_CITATION) ?? []).length
        const ids = (text.match(ID_CITATION) ?? []).length
        if (paths === 0 && ids === 0) continue
        counts[pkg]!.paths += paths
        counts[pkg]!.ids += ids
        sites.push(`${relative(PACKAGES_DIR, file).replaceAll("\\", "/")} (paths ${paths}, ids ${ids})`)
      }
  }
  return { counts, sites, files }
}

describe("plan-citation ledger", () => {
  test("every package with a src/ has a ledger line", () => {
    const { counts } = scan()
    expect(Object.keys(counts).sort()).toEqual(Object.keys(LEDGER).sort())
  })

  test("neither citation form grew, and no ledger line is stale", () => {
    const { counts } = scan()
    const drift: string[] = []
    for (const [pkg, allowed] of Object.entries(LEDGER)) {
      const actual = counts[pkg] ?? { paths: 0, ids: 0 }
      for (const form of ["paths", "ids"] as const) {
        const got = actual[form]
        const cap = allowed[form]
        if (got === cap) continue
        drift.push(
          got > cap
            ? `${pkg}: ${got} ${form}-form plan citations, ledger allows ${cap}. Such a citation expires when the work lands — cite notes/, doc/, or the commit, or just say the thing.`
            : `${pkg}: ${got} ${form}-form plan citations, ledger still says ${cap}. Lower it to ${got}.`,
        )
      }
    }
    expect(drift).toEqual([])
  })

  test("the scan is reading real files (vacuity)", () => {
    const { counts, files } = scan()
    expect(Object.keys(counts).length).toBeGreaterThan(10)
    expect(files, "no source files found — the scan reached nothing").toBeGreaterThan(100)
  })
})
