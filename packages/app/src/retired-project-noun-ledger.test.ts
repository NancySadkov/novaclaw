import { describe, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"

const RETIRED_NOUN = /novaclaw\.json(?!c)|ProjectFile|ProjectExclusion|project-file\.ts|projectHidden|hiddenByProject/g

const HERE = resolve(import.meta.dir)
const REPO = resolve(HERE, "..", "..", "..")
const PACKAGES_DIR = join(REPO, "packages")
const SELF = join(HERE, "retired-project-noun-ledger.test.ts")
const EXCLUDED = ["node_modules", "dist", "out", ".ts-dist", "gen"]

const BASELINE: Record<string, number> = {
  novaclaw: 16,
  app: 13,
  core: 12,
  server: 1,
  ui: 1,
}

function sourceFiles(dir: string, acc: string[] = []): string[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return acc
  }
  for (const entry of entries) {
    if (EXCLUDED.includes(entry) || entry === "migration") continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) sourceFiles(full, acc)
    else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) acc.push(full)
  }
  return acc
}

function scan(): { counts: Record<string, number>; sites: string[] } {
  const counts: Record<string, number> = {}
  const sites: string[] = []
  for (const pkg of readdirSync(PACKAGES_DIR)) {
    const src = join(PACKAGES_DIR, pkg, "src")
    try {
      if (!statSync(src).isDirectory()) continue
    } catch {
      continue
    }
    counts[pkg] = 0
    for (const root of ["src", "test", "script"])
      for (const file of sourceFiles(join(PACKAGES_DIR, pkg, root))) {
        if (file === SELF) continue
        const hits = (readFileSync(file, "utf8").match(RETIRED_NOUN) ?? []).length
        if (hits === 0) continue
        counts[pkg] = (counts[pkg] ?? 0) + hits
        sites.push(`${relative(REPO, file)}: ${hits}`)
      }
  }
  return { counts, sites }
}

describe("the retired project-file noun is a ratchet", () => {
  test("no package mentions it more than its recorded count", () => {
    const { counts, sites } = scan()
    const nonzero = Object.fromEntries(
      Object.entries(counts)
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    )
    if (JSON.stringify(nonzero) !== JSON.stringify(BASELINE))
      throw new Error(
        [
          "The retired-noun counts moved. Lower BASELINE in the same commit that cleans a file; never raise it.",
          `  expected: ${JSON.stringify(BASELINE)}`,
          `  observed: ${JSON.stringify(nonzero)}`,
          "",
          `${sites.length} file(s) still name the retired noun (verbatim: \`novaclaw.json\`, \`ProjectFile\`, \`ProjectFileCache\`, \`ProjectExclusion\`, \`project-file.ts\`, \`projectHidden\`, \`hiddenByProject\`):`,
          ...sites,
        ].join("\n"),
      )
  })
})
