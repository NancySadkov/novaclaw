import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const PKG = path.resolve(import.meta.dir, "..")
const SRC = path.join(PKG, "src")

interface Manifest {
  readonly exports?: Record<string, string>
  readonly [key: string]: unknown
}

const manifest = JSON.parse(fs.readFileSync(path.join(PKG, "package.json"), "utf8")) as Manifest

const RUNTIME_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"] as const

interface Source {
  readonly name: string
  readonly text: string
}

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1")

function collect(dir: string, out: Source[]): Source[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collect(full, out)
      continue
    }
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts")) continue
    out.push({
      name: path.relative(PKG, full).replaceAll("\\", "/"),
      text: stripComments(fs.readFileSync(full, "utf8")),
    })
  }
  return out
}

const sources = collect(SRC, [])

function specifiersIn(text: string): string[] {
  const found = new Set<string>()
  for (const re of [
    /(?:^|[^\w$"'`])from\s*["']([^"'\n]+)["']/gm,
    /(?:^|[\s;{}()])import\s*["']([^"'\n]+)["']/gm,
    /\bimport\s*\(\s*["']([^"'\n]+)["']/g,
    /\brequire\s*\(\s*["']([^"'\n]+)["']/g,
  ])
    for (const match of text.matchAll(re)) found.add(match[1]!)
  return [...found]
}

const isOwn = (specifier: string): boolean => specifier.startsWith("./") || specifier.startsWith("../")

function resolve(fromFile: string, specifier: string): string | undefined {
  const base = path.resolve(PKG, path.dirname(fromFile), specifier)
  for (const candidate of [base.replace(/\.js$/, ".ts"), `${base}.ts`, path.join(base, "index.ts"), base])
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile())
      return path.relative(PKG, candidate).replaceAll("\\", "/")
  return undefined
}

function walkFromBarrel(): { reached: Set<string>; unresolved: string[]; foreign: string[] } {
  const byName = new Map(sources.map((file) => [file.name, file]))
  const reached = new Set<string>()
  const unresolved: string[] = []
  const foreign: string[] = []
  const queue = ["src/v2/index.ts"]
  while (queue.length > 0) {
    const name = queue.pop()!
    if (reached.has(name)) continue
    reached.add(name)
    const file = byName.get(name)
    if (file === undefined) {
      unresolved.push(`${name} (reached but not in the sweep)`)
      continue
    }
    for (const specifier of specifiersIn(file.text)) {
      if (!isOwn(specifier)) {
        foreign.push(`${name} → ${specifier}`)
        continue
      }
      const target = resolve(name, specifier)
      if (target === undefined) unresolved.push(`${name} → ${specifier} (resolves to nothing on disk)`)
      else queue.push(target)
    }
  }
  return { reached, unresolved, foreign: foreign.sort() }
}

describe("the sweep", () => {
  test("actually has the package to look at", () => {
    expect(sources.length).toBeGreaterThanOrEqual(15)
    expect(sources.map((file) => file.name)).toContain("src/v2/index.ts")
  })
})

describe("the manifest declares no runtime dependency", () => {
  test("dependencies, peerDependencies and optionalDependencies are all empty", () => {
    const declared: string[] = []
    for (const field of RUNTIME_FIELDS)
      for (const name of Object.keys((manifest[field] as Record<string, string> | undefined) ?? {}))
        declared.push(`${field}.${name}`)
    expect(
      declared,
      [
        "packages/sdk/js declared a runtime dependency.",
        "The standing decision (todo.md) is that `@novaclaw/sdk` carries ZERO of them: it is imported by",
        "the renderer, and a browser-facing package that needs an npm install is not one.",
        "If the code genuinely needs a host capability, it belongs in packages/novaclaw or the desktop",
        "main process, not here — that is why `src/v2/server.ts` was deleted.",
      ].join("\n"),
    ).toEqual([])
  })

  test("every exports subpath resolves to a file that exists", () => {
    const dangling = Object.entries(manifest.exports ?? {})
      .filter(([, target]) => !fs.existsSync(path.resolve(PKG, target)))
      .map(([subpath, target]) => `${subpath} → ${target}`)
    expect(dangling).toEqual([])
    expect(Object.keys(manifest.exports ?? {}).length).toBeGreaterThan(0)
  })
})

describe("the source graph imports nothing this package does not own", () => {
  test("no file under src/ names a foreign specifier", () => {
    const offenders = sources
      .flatMap((file) =>
        specifiersIn(file.text)
          .filter((specifier) => !isOwn(specifier))
          .map((specifier) => `${file.name} → ${specifier}`),
      )
      .sort()
    expect(
      offenders,
      [
        "A file under packages/sdk/js/src imports something outside the package.",
        "Both kinds are the same defect here: an npm package makes the manifest lie, and a `node:`",
        "builtin makes the barrel unusable in a browser without the manifest changing at all.",
        "This is the check the package.json assertion above CANNOT make.",
      ].join("\n"),
    ).toEqual([])
  })

  test("the browser-facing barrel's transitive graph is closed, and reaches the whole package", () => {
    const { reached, unresolved, foreign } = walkFromBarrel()
    expect(foreign, "src/v2/index.ts transitively imports a foreign module").toEqual([])
    expect(unresolved, "a specifier in the barrel's graph points at nothing on disk").toEqual([])
    expect(reached.size).toBeGreaterThanOrEqual(15)
    expect([...reached]).toContain("src/v2/gen/core/serverSentEvents.gen.ts")
    const orphans = sources.map((file) => file.name).filter((name) => !reached.has(name))
    expect(orphans, "unreferenced file(s) under src/ — delete them or wire them in").toEqual([])
  })
})

describe("the guard actually bites (negative control)", () => {
  test("the foreign-specifier predicate classifies the real regression", () => {
    expect(isOwn("cross-spawn")).toBe(false)
    expect(isOwn("node:child_process")).toBe(false)
    expect(isOwn("fs")).toBe(false)
    expect(isOwn("@novaclaw/core")).toBe(false)
    expect(isOwn("./client.js")).toBe(true)
    expect(isOwn("../error-interceptor.js")).toBe(true)
    expect(isOwn("./gen/client/client.gen.js")).toBe(true)
  })

  test("the extractor sees every mechanism, not just `import … from`", () => {
    expect(specifiersIn(`import launch from "cross-spawn"`)).toEqual(["cross-spawn"])
    expect(specifiersIn(`export * from "./server.js"`)).toEqual(["./server.js"])
    expect(specifiersIn(`export { stop } from "../process.js"`)).toEqual(["../process.js"])
    expect(specifiersIn(`import "cross-spawn"`)).toEqual(["cross-spawn"])
    expect(specifiersIn(`const m = await import("node:child_process")`)).toEqual(["node:child_process"])
    expect(specifiersIn(`const { spawn } = require("cross-spawn")`)).toEqual(["cross-spawn"])
    expect(specifiersIn(stripComments(`// it used to import launch from "cross-spawn"\nconst x = 1`))).toEqual([])
    expect(specifiersIn(`{ in: "body", key: "from" },\n            { in: "query", key: "limit" },`)).toEqual([])
  })

  test("the offender sweep can report a non-empty list", () => {
    const synthetic: Source = { name: "src/rogue.ts", text: `import launch from "cross-spawn"` }
    const offenders = [synthetic]
      .flatMap((file) =>
        specifiersIn(file.text)
          .filter((specifier) => !isOwn(specifier))
          .map((specifier) => `${file.name} → ${specifier}`),
      )
      .sort()
    expect(offenders).toEqual(["src/rogue.ts → cross-spawn"])
  })

  test("resolution answers undefined for a specifier that points at nothing", () => {
    expect(resolve("src/v2/index.ts", "./client.js")).toBe("src/v2/client.ts")
    expect(resolve("src/v2/index.ts", "./server.js")).toBeUndefined()
    expect(resolve("src/v2/client.ts", "../process.js")).toBeUndefined()
  })
})
