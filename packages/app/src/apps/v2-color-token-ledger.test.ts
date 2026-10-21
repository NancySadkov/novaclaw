import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const here = path.dirname(fileURLToPath(import.meta.url))
const appSrc = path.resolve(here, "..")
const uiSrc = path.resolve(appSrc, "../../ui/src")
const sessionUiSrc = path.resolve(appSrc, "../../session-ui/src")
const colorsCss = path.join(uiSrc, "styles/tailwind/colors.css")

const COLOR_UTILITIES = ["text", "bg", "border", "ring", "fill", "stroke", "outline", "decoration", "shadow", "accent"]

const CLASS_RE = new RegExp(String.raw`(?:^|[\s"'\`:!])(${COLOR_UTILITIES.join("|")})-(v2-[a-z0-9-]+)`, "g")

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
      if (entry === "node_modules" || entry === "dist" || entry.startsWith(".")) continue
      const full = path.join(dir, entry)
      if (statSync(full).isDirectory()) {
        walk(full)
        continue
      }
      if (!/\.(tsx|ts)$/.test(entry)) continue
      if (entry.endsWith(".test.ts") || entry.endsWith(".test.tsx")) continue
      out.push(full)
    }
  }
  walk(root)
  return out
}

function definedTokens(): Set<string> {
  const css = readFileSync(colorsCss, "utf8")
  const names = new Set<string>()
  for (const match of css.matchAll(/--color-(v2-[a-z0-9-]+)\s*:/g)) names.add(match[1]!)
  return names
}

function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")
}

describe("v2 colour token ledger", () => {
  const tokens = definedTokens()

  test("colors.css actually parsed", () => {
    expect(tokens.size).toBeGreaterThan(50)
    expect(tokens.has("v2-border-border-base")).toBe(true)
  })

  test("every v2 colour class in the UI tree names a defined token", () => {
    const offenders: string[] = []
    for (const root of [appSrc, uiSrc, sessionUiSrc]) {
      for (const file of sourceFiles(root)) {
        const text = code(readFileSync(file, "utf8"))
        for (const match of text.matchAll(CLASS_RE)) {
          const token = match[2]!
          if (tokens.has(token)) continue
          const line = text.slice(0, match.index).split("\n").length
          offenders.push(`${path.relative(appSrc, file)}:${line} → ${match[1]}-${token}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
