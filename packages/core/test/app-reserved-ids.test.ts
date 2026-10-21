import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { AppRegistry } from "@novaclaw/core/app-registry"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..")

const CORE = "packages/core/src/app-registry.ts"
const APP = "packages/app/src/apps/registry.tsx"
const LABELS = "packages/app/src/apps/app-label.ts"

const read = (name: string) => fs.readFileSync(path.join(ROOT, name), "utf8")

function reservedIn(source: string): string[] | undefined {
  const open = source.indexOf("RESERVED_IDS = new Set([")
  if (open < 0) return undefined
  const close = source.indexOf("])", open)
  if (close < 0) return undefined
  return [...source.slice(open, close).matchAll(/"([^"\n]+)"/g)].map((match) => match[1]!)
}

function builtinTileIds(source: string): string[] | undefined {
  const open = source.indexOf("export const BUILTIN_APP_LABELS = {")
  if (open < 0) return undefined
  const close = source.indexOf("\n} as const", open)
  if (close < 0) return undefined
  return [...source.slice(open, close).matchAll(/^ {2}(?:"([^"\n]+)"|([A-Za-z_$][\w$]*))\s*:\s*\{/gm)].map(
    (match) => match[1] ?? match[2]!,
  )
}

const core = reservedIn(read(CORE))
const app = reservedIn(read(APP))
const tiles = builtinTileIds(read(LABELS))

describe("the reader found all three declarations", () => {
  test("each file yields a non-trivial list", () => {
    expect(core, `${CORE} — RESERVED_IDS not found`).toBeDefined()
    expect(app, `${APP} — RESERVED_IDS not found`).toBeDefined()
    expect(tiles, `${LABELS} — BUILTIN_APP_LABELS not found`).toBeDefined()
    expect(core!.length).toBeGreaterThanOrEqual(14)
    expect(app!.length).toBeGreaterThanOrEqual(14)
    expect(tiles!.length).toBeGreaterThanOrEqual(9)
    for (const list of [core!, app!, tiles!]) expect(list).toContain("contacts")
    for (const retired of ["chats", "tasks"]) {
      for (const list of [core!, app!]) expect(list).toContain(retired)
      expect(tiles!).not.toContain(retired)
    }
  })

  test("no duplicates in either list", () => {
    expect(core!.filter((id, index) => core!.indexOf(id) !== index)).toEqual([])
    expect(app!.filter((id, index) => app!.indexOf(id) !== index)).toEqual([])
  })
})

describe("the two RESERVED_IDS lists are the same list", () => {
  test("core and app reserve exactly the same ids", () => {
    const onlyCore = core!.filter((id) => !app!.includes(id))
    const onlyApp = app!.filter((id) => !core!.includes(id))
    expect(
      { onlyCore, onlyApp },
      [
        "The two RESERVED_IDS declarations have diverged.",
        `  ${CORE}`,
        `  ${APP}`,
        "They are declared mirrors: the first guards the tool + HTTP path, the second guards the",
        "in-process registerApp a plugin calls in the renderer. An id reserved on only one side can",
        "still be squatted through the other. Add it to BOTH, or remove it from both.",
      ].join("\n"),
    ).toEqual({ onlyCore: [], onlyApp: [] })
  })

  test("the runtime guard agrees with the source the reader parsed", () => {
    for (const id of core!)
      expect(() => AppRegistry.normalize({ title: id, id, open: { type: "route", value: "files" } })).toThrow(
        /reserved/,
      )
    expect(AppRegistry.normalize({ title: "Stock prices", open: { type: "route", value: "files" } }).id).toBe(
      "stock-prices",
    )
  })
})

describe("every built-in tile id is reserved", () => {
  test("BUILTIN_APP_LABELS ⊆ RESERVED_IDS", () => {
    const unreserved = tiles!.filter((id) => !core!.includes(id) || !app!.includes(id))
    expect(
      unreserved,
      [
        "A built-in home tile's id is not reserved.",
        "A plugin or an agent can register an app under that id and shadow the built-in.",
        `Add it to RESERVED_IDS in BOTH ${CORE} and ${APP}.`,
      ].join("\n"),
    ).toEqual([])
  })

  test("debug specifically", () => {
    expect(tiles).toContain("debug")
    expect(core).toContain("debug")
    expect(app).toContain("debug")
  })
})

describe("the readers actually bite (negative control)", () => {
  test("a divergence and a missing tile are both reported", () => {
    const synthetic = 'const RESERVED_IDS = new Set([\n  "chats",\n  "notes",\n])'
    expect(reservedIn(synthetic)).toEqual(["chats", "notes"])
    expect(["chats", "notes", "debug"].filter((id) => !reservedIn(synthetic)!.includes(id))).toEqual(["debug"])
    const other = reservedIn('const RESERVED_IDS = new Set([\n  "chats",\n  "debug",\n])')!
    expect(other.filter((id) => !reservedIn(synthetic)!.includes(id))).toEqual(["debug"])
    expect(reservedIn(synthetic)!.filter((id) => !other.includes(id))).toEqual(["notes"])
  })

  test("a declaration the reader cannot find reports undefined rather than an empty list", () => {
    expect(reservedIn("const OTHER = new Set([])")).toBeUndefined()
    expect(builtinTileIds("export const OTHER = {}")).toBeUndefined()
    const labels = [
      "export const BUILTIN_APP_LABELS = {",
      '  chats: { name: "Chats", subtitle: "s" },',
      '  "memory-graph": { name: "M", subtitle: "s" },',
      "} as const satisfies Record<string, never>",
    ].join("\n")
    expect(builtinTileIds(labels)).toEqual(["chats", "memory-graph"])
  })
})
