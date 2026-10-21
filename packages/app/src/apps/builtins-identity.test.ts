import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const source = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "builtins.tsx"), "utf8").replace(
  /\/\*[\s\S]*?\*\/|(^|[^:])\/\/[^\n]*/g,
  "$1 ",
)

describe("builtins.tsx", () => {
  test("🔴 the app array is built ONCE, not per call", () => {
    expect(source).not.toMatch(/return\s*\(\s*\)\s*=>\s*\[/)
    expect(source).toMatch(/const apps:\s*HomeApp\[\]\s*=\s*\[/)
    expect(source).toMatch(/return\s*\(\s*\)\s*=>\s*apps/)
  })

  test("⚠️ the reactive fields stay reactive — as GETTERS, not frozen values", () => {
    expect(source).toMatch(/get title\(\)/)
    expect(source).toMatch(/get subtitle\(\)/)
    expect(source).not.toMatch(/\btitle:\s*name\(/)
    expect(source).not.toMatch(/\bsubtitle:\s*sub\(/)
  })

  test("every built-in has both", () => {
    const ids = [...source.matchAll(/^\s{6}id:\s*"([a-z]+)"/gm)].map((match) => match[1])
    expect(ids.length).toBeGreaterThan(8)
    expect([...source.matchAll(/get title\(\)/g)].length).toBe(ids.length)
    expect([...source.matchAll(/get subtitle\(\)/g)].length).toBe(ids.length)
  })
})

describe("home-screen.tsx", () => {
  const home = readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "pages", "home-screen", "home-screen.tsx"),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/[^\n]*/g, "$1 ")

  test("🔴 PAGES are keyed by index, TILES by identity", () => {
    expect(home).toMatch(/<Index each=\{pages\(\)\}>/)
    expect(home).not.toMatch(/<For each=\{pages\(\)\}>\s*\{\(pageApps/)
    expect(home).toMatch(/<For each=\{pageApps\(\)\}>/)
  })
})
