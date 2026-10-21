import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"


const APP_SRC = resolve(import.meta.dir, "..")

const THE_WRAPPER = "utils/settled-resource.ts"

const BARE_RESOURCE = /(?<![A-Za-z0-9_$.])createResource\s*\(/g

const CATCH_ARROW =
  /\.catch\s*\(\s*(?:\([^()]*\)|[A-Za-z0-9_$]+)\s*=>\s*(\(\s*(?:\[\s*\]|\{\s*\}|""|''|0)\s*\)|\[\s*\]|""|''|0)(?![A-Za-z0-9_$.])/g

const CATCH_BLOCK = /\bcatch\s*(?:\([^()]*\))?\s*\{\s*return\s+\(?\s*(\[\s*\]|\{\s*\}|""|''|0)(?![A-Za-z0-9_$.])/g

const ASYNC_WINDOW = 400

const LEDGER: { resources: Record<string, number>; folds: Record<string, number> } = {
  resources: {
    "app.tsx": 2,
    "components/dialog-select-directory-v2.tsx": 2,
    "components/dialog-select-server.tsx": 1,
    "components/settings-v2/appearance.tsx": 1,
    "components/settings-v2/computer.tsx": 1,
    "components/settings-v2/general.tsx": 1,
    "components/settings-v2/identity.tsx": 1,
    "components/settings-v2/instance-resources.tsx": 1,
    "components/settings-v2/officer-messengers.tsx": 1,
    "components/settings-v2/models.tsx": 1,
    "components/settings-v2/nova-health.tsx": 2,
    "components/settings-v2/policies.tsx": 1,
    "components/settings-v2/servers.tsx": 1,
    "context/language.tsx": 1,
    "pages/directory-layout.tsx": 1,
    "pages/session/composer/session-responder-dock.tsx": 1,
    "utils/persist.ts": 1,
  },
  folds: {
    "components/dialog-select-directory-v2.tsx": 1,
    "components/dialog-select-file.tsx": 2,
    "components/directory-picker-domain.ts": 2,
    "components/settings-v2/servers.tsx": 1,
    "context/notification.tsx": 1,
    "context/session-gone.ts": 1,
    "pages/contacts.tsx": 2,
    "pages/debug.tsx": 1,
    "utils/instance-fetch.ts": 1,
  },
}

export function stripComments(text: string): string {
  let out = ""
  let i = 0
  let mode: "code" | "line" | "block" | "single" | "double" | "template" = "code"
  while (i < text.length) {
    const c = text[i]!
    const next = text[i + 1]
    if (mode === "code") {
      if (c === "/" && next === "/") {
        mode = "line"
        i += 2
        continue
      }
      if (c === "/" && next === "*") {
        mode = "block"
        i += 2
        continue
      }
      if (c === "'") mode = "single"
      else if (c === '"') mode = "double"
      else if (c === "`") mode = "template"
      out += c
      i += 1
      continue
    }
    if (mode === "line") {
      if (c === "\n") {
        mode = "code"
        out += c
      }
      i += 1
      continue
    }
    if (mode === "block") {
      if (c === "*" && next === "/") {
        mode = "code"
        i += 2
        continue
      }
      if (c === "\n") out += c
      i += 1
      continue
    }
    if (c === "\\") {
      out += "  "
      i += 2
      continue
    }
    if ((mode === "single" && c === "'") || (mode === "double" && c === '"') || (mode === "template" && c === "`"))
      mode = "code"
    out += c
    i += 1
  }
  return out
}

export interface Site {
  readonly line: number
  readonly source: string
}

export function scanText(raw: string): { resources: Site[]; folds: Site[] } {
  const text = stripComments(raw)
  const lines = text.split("\n")
  const lineAt = (index: number) => text.slice(0, index).split("\n").length
  const site = (index: number): Site => ({ line: lineAt(index), source: lines[lineAt(index) - 1]?.trim() ?? "" })

  const resources: Site[] = []
  const folds: Site[] = []
  for (const match of text.matchAll(BARE_RESOURCE)) resources.push(site(match.index))
  for (const match of text.matchAll(CATCH_ARROW)) folds.push(site(match.index + match[0].length))
  for (const match of text.matchAll(CATCH_BLOCK)) {
    const before = text.slice(Math.max(0, match.index - ASYNC_WINDOW), match.index)
    if (!before.includes("await ") && !before.includes(".then(")) continue
    folds.push(site(match.index + match[0].length))
  }
  return { resources, folds }
}

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      sourceFiles(full, acc)
      continue
    }
    if (!entry.endsWith(".ts") && !entry.endsWith(".tsx")) continue
    if (entry.includes(".test.")) continue
    acc.push(full)
  }
  return acc
}

function scan() {
  const resources: Record<string, Site[]> = {}
  const folds: Record<string, Site[]> = {}
  for (const file of sourceFiles(APP_SRC)) {
    const rel = relative(APP_SRC, file).replaceAll("\\", "/")
    if (rel === THE_WRAPPER) continue
    const found = scanText(readFileSync(file, "utf8"))
    if (found.resources.length) resources[rel] = found.resources
    if (found.folds.length) folds[rel] = found.folds
  }
  return { resources, folds }
}

function drift(found: Record<string, Site[]>, allowed: Record<string, number>, form: string): string[] {
  const out: string[] = []
  for (const file of new Set([...Object.keys(found), ...Object.keys(allowed)]).values()) {
    const sites = found[file] ?? []
    const cap = allowed[file] ?? 0
    if (sites.length === cap) continue
    const where = sites.map((s) => `\n      ${file}:${s.line}  ${s.source}`).join("")
    out.push(
      sites.length > cap
        ? `${file}: ${sites.length} ${form}, ledger allows ${cap}.${where}`
        : `${file}: ${sites.length} ${form}, ledger still says ${cap}. Lower it to ${sites.length}${cap && !sites.length ? " (delete the line)" : ""}.${where}`,
    )
  }
  return out
}

describe("the settled-resource ledger", () => {
  test("no new bare createResource, and no ledger line is stale", () => {
    expect(drift(scan().resources, LEDGER.resources, "bare createResource call(s)")).toEqual([])
  })

  test("no new handler folds a failed read into an empty collection", () => {
    expect(drift(scan().folds, LEDGER.folds, "error handler(s) folding into an empty value")).toEqual([])
  })

  test("POSITIVE CONTROL — the detectors flag a module that does the thing", () => {
    const bad = `
      import { createResource } from "solid-js"
      export function Panel() {
        const [rows] = createResource(source, async () => {
          try {
            return await listThings(base)
          } catch {
            return [] as Thing[]
          }
        })
        const [more] = createResource(source, (s) => listMore(s).catch(() => []))
        const [shape] = createResource(source, (s) => readShape(s).catch(() => ({})))
        return rows()
      }
    `
    const found = scanText(bad)
    expect(found.resources.map((s) => s.source)).toEqual([
      "const [rows] = createResource(source, async () => {",
      "const [more] = createResource(source, (s) => listMore(s).catch(() => []))",
      "const [shape] = createResource(source, (s) => readShape(s).catch(() => ({})))",
    ])
    expect(found.folds.map((s) => s.source)).toEqual([
      "const [more] = createResource(source, (s) => listMore(s).catch(() => []))",
      "const [shape] = createResource(source, (s) => readShape(s).catch(() => ({})))",
      "return [] as Thing[]",
    ])
  })

  test("NEGATIVE CONTROL — the sanctioned shapes and the prose about them are NOT flagged", () => {
    const good = `
      /** Never write createResource(...) directly, and never .catch(() => []) a listing. */
      // createResource(source, () => x.catch(() => []))
      const [rows] = createSettledResource(source, (s) => listThings(s))
      const guarded = read(s).catch(() => undefined)
      void sync.updateConfig(patch).catch(() => {})
      const url = "https://example.invalid/a//b" // a path with // in a string
      function order(): string[] {
        try {
          return JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[]
        } catch {
          return []
        }
      }
    `
    const found = scanText(good)
    expect(found.resources).toEqual([])
    expect(found.folds).toEqual([])
  })

  test("the scan is reading real files (vacuity)", () => {
    const found = scan()
    expect(sourceFiles(APP_SRC).length).toBeGreaterThan(100)
    expect(Object.keys(found.resources).length).toBeGreaterThan(10)
    expect(Object.keys(found.folds).length).toBeGreaterThan(5)
    for (const converted of [
      "components/settings-v2/trash.tsx",
      "pages/home-screen/community-network.tsx",
    ])
      expect(found.resources[converted], `${converted} went back to a bare createResource`).toBeUndefined()
  })
})
