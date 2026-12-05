import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { Glob } from "bun"
import { dirname, join, relative, resolve } from "node:path"

const PACKAGES = resolve(import.meta.dir, "..", "..")
const APP_SRC = join(PACKAGES, "app", "src")
const CORE_SRC = join(PACKAGES, "core", "src")
const SERVER_ONLY = [/^drizzle-orm(\/|$)/, /\.sql$/, /^bun:/, /^node:(fs|child_process|worker_threads|net|os)(\/|$)/]

const STATEMENT = /(?:^|\n)\s*(import|export)\s+([^;]*?)\s+from\s+["']([^"']+)["']/g

export const runtimeImports = (text: string): readonly string[] =>
  [...text.matchAll(STATEMENT)].flatMap((match) => {
    const clause = match[2]!.trim()
    if (clause.startsWith("type ")) return []
    const braces = /^\{([\s\S]*)\}$/.exec(clause)
    if (braces) {
      const names = braces[1]!.split(",").map((name) => name.trim()).filter(Boolean)
      if (names.length > 0 && names.every((name) => name.startsWith("type "))) return []
    }
    return [match[3]!]
  })

const resolveCore = (from: string, specifier: string): string | undefined => {
  const base = specifier.startsWith("@novaclaw/core/")
    ? join(CORE_SRC, specifier.slice("@novaclaw/core/".length))
    : specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : undefined
  if (base === undefined) return undefined
  return [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), base].find((path) => existsSync(path) && path.endsWith(".ts"))
}

const leaks = (entry: string): string[] => {
  const found: string[] = []
  const seen = new Set<string>()
  const walk = (file: string, chain: string[]) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const specifier of runtimeImports(readFileSync(file, "utf8"))) {
      if (SERVER_ONLY.some((pattern) => pattern.test(specifier))) {
        found.push([...chain, relative(PACKAGES, file), specifier].join(" -> "))
        continue
      }
      const next = resolveCore(file, specifier)
      if (next !== undefined && next.startsWith(CORE_SRC)) walk(next, [...chain, relative(PACKAGES, file)])
    }
  }
  walk(entry, [])
  return found
}

describe("the renderer never bundles server code", () => {
  test("🔴 nothing the app imports from core at runtime reaches the database or the host system", async () => {
    const offenders: string[] = []
    for await (const file of new Glob("**/*.{ts,tsx}").scan(APP_SRC)) {
      if (file.includes(".test.")) continue
      const path = join(APP_SRC, file)
      const text = readFileSync(path, "utf8")
      if (!runtimeImports(text).some((specifier) => specifier.startsWith("@novaclaw/core/"))) continue
      for (const leak of leaks(path)) offenders.push(leak)
    }
    expect(offenders, "import the pure module, or the type with `import type`").toEqual([])
  })

  test("a type-only import is not followed, a runtime one is", () => {
    expect(runtimeImports('import type { A } from "x"\nimport { type B, type C } from "y"\nimport { D } from "z"')).toEqual(["z"])
    expect(runtimeImports('export * from "./words"\nexport type { E } from "./store"')).toEqual(["./words"])
  })
})
