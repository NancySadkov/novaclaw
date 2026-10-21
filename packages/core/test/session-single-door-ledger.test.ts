import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const here = path.dirname(fileURLToPath(import.meta.url))
const coreSrc = path.resolve(here, "../src")
const packages = path.resolve(here, "../../")

const INSERT_SITE = "core/src/session/projector.ts"
const PUBLISH_SITE = "core/src/session.ts"

function sourceFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry === "node_modules" || entry === "dist" || entry === "gen" || entry.startsWith(".")) continue
      const full = path.join(dir, entry)
      if (statSync(full).isDirectory()) {
        walk(full)
        continue
      }
      if (!/\.tsx?$/.test(entry)) continue
      if (/\.(test|smoke)\.tsx?$/.test(entry)) continue
      out.push(full)
    }
  }
  walk(root)
  return out
}

const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")

const label = (file: string) =>
  path
    .relative(packages, file)
    .replaceAll("\\", "/")
    .replace(/^([^/]+)\//, "$1/")

const sitesMatching = (pattern: RegExp): string[] => {
  const hits: string[] = []
  for (const dir of readdirSync(packages)) {
    const src = path.join(packages, dir, "src")
    try {
      if (!statSync(src).isDirectory()) continue
    } catch {
      continue
    }
    for (const file of sourceFiles(src)) {
      if (pattern.test(code(readFileSync(file, "utf8")))) hits.push(label(file))
    }
  }
  return hits.sort()
}

describe("a session has exactly one door into existence", () => {
  test("the ledger's own instrument works", () => {
    expect(sourceFiles(coreSrc).length).toBeGreaterThan(100)
  })

  test("SessionTable is INSERTED in exactly one place — the projector", () => {
    expect(sitesMatching(/\.insert\(\s*SessionTable\s*\)/)).toEqual([INSERT_SITE])
  })

  test("SessionRecordEvent.Created has exactly one PUBLISHER — createSessionRecord", () => {
    expect(sitesMatching(/\.publish\(\s*SessionRecordEvent\.Created/)).toEqual([PUBLISH_SITE])
  })

  test("the guard is still IN the one seam", () => {
    const seam = code(readFileSync(path.join(coreSrc, "session.ts"), "utf8"))
    expect(seam).toContain("input.parentID === undefined")
    expect(seam).toContain("AgentV2.POSTURE_IDS.has(input.agent)")
  })
})

describe("a session has exactly one completion door and one explicit-stop boundary", () => {
  test("only the runner publishes completion after reviewing exit(result)", () => {
    expect(sitesMatching(/\.publish\(\s*SessionEvent\.Completed/)).toEqual(["core/src/session/runner/llm.ts"])
    const exit = code(readFileSync(path.join(coreSrc, "tool", "exit.ts"), "utf8"))
    expect(exit).not.toContain("SessionEvent.Completed")
  })

  test("only the two concrete executors may record explicit stop authority", () => {
    expect(sitesMatching(/\.requestInterrupt\(/)).toEqual([
      "core/src/session/execution/local.ts",
      "novaclaw/src/session-worker/execution.ts",
    ])
  })

  test("boot recovery adopts ONLY through the stopped-session gate", () => {
    const boot = code(readFileSync(path.join(coreSrc, "session", "boot-recovery.ts"), "utf8"))
    expect(boot).toContain("holdStopped({ db: input.db, adopt: input.execution.adopt })")
    expect(boot.match(/input\.execution\.adopt/g)).toHaveLength(1)
  })

  test("the autonomous drive contains no count or wall-clock completion authority", () => {
    const drive = code(readFileSync(path.join(coreSrc, "session", "runner", "drive.ts"), "utf8"))
    expect(drive).not.toContain("MAX_DRIVE_")
    expect(drive).not.toContain('kind: "complete"')
    expect(drive).not.toContain('kind: "settle"')
    expect(drive).not.toContain('kind: "cap"')
  })
})
