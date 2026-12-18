import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { stripComments } from "../../test/lib/source-scan"


const DIR = import.meta.dir

const NODE_ALLOWED = new Set(["process-runner.ts", "tools-basic.ts", "store.ts"])

function violationFor(filename: string, spec: string): string | undefined {
  if (spec === "effect") return undefined
  if (spec.startsWith("./")) return undefined
  if (spec === "../util/hash") return undefined
  if (spec === "../util/path") return undefined
  if (spec === "../util/directory") return undefined
  if (spec === "../util/kill-tree") return undefined
  if (spec === "../util/owned-processes") return undefined
  if (spec === "../util/process-job") return undefined
  if (spec === "../util/token") return undefined
  if (spec === "@novaclaw/schema/log") return undefined
  if (spec === "../presence") return undefined
  if (spec.startsWith("node:")) {
    return NODE_ALLOWED.has(filename) ? undefined : `node: import "${spec}" not allowed in ${filename}`
  }
  if (spec.startsWith("drizzle-orm")) {
    return filename === "sql.ts" || filename === "store.ts"
      ? undefined
      : `drizzle-orm import "${spec}" only allowed in sql.ts/store.ts (got ${filename})`
  }
  if (spec.startsWith("../database/")) {
    return filename === "store.ts"
      ? undefined
      : `../database import "${spec}" only allowed in store.ts (got ${filename})`
  }
  return `disallowed import "${spec}" in ${filename}`
}

function specifiersOf(source: string): string[] {
  const stripped = stripComments(source)
  const specs: string[] = []
  let m: RegExpExecArray | null
  const from = /\bfrom\s+["']([^"']+)["']/g
  while ((m = from.exec(stripped)) !== null) specs.push(m[1]!)
  const sideEffect = /(?:^|[\n;])\s*import\s+["']([^"']+)["']/g
  while ((m = sideEffect.exec(stripped)) !== null) specs.push(m[1]!)
  return specs.filter((s) => !/\s/.test(s))
}

const engineFiles = readdirSync(DIR).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))

describe("jh import whitelist", () => {
  test("at least the Phase-1 engine files are present", () => {
    expect(engineFiles).toContain("step.ts")
    expect(engineFiles).toContain("extract.ts")
  })

  for (const filename of engineFiles) {
    test(`${filename} imports only whitelisted specifiers`, () => {
      const source = readFileSync(join(DIR, filename), "utf8")
      const violations = specifiersOf(source)
        .map((spec) => violationFor(filename, spec))
        .filter((v): v is string => v !== undefined)
      expect(violations).toEqual([])
    })
  }
})
