import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const here = import.meta.dir

const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8")

const tabIds = (): string[] =>
  [...read("debug.tsx").matchAll(/\{\s*id:\s*"([a-z]+)"\s*as\s*const,\s*label:\s*"/g)].map((match) => match[1]!)

const cssRevealIds = (): string[] =>
  [...read("debug.css").matchAll(/data-active-tab="([a-z]+)"/g)].map((match) => match[1]!)

const sectionIds = (): string[] =>
  [...read("debug.tsx").matchAll(/data-debug-tab="([a-z]+)"/g)].map((match) => match[1]!)

describe("the Debug app's tabs", () => {
  test("the rail still parses, so an empty result cannot pass vacuously", () => {
    expect(tabIds().length, "no Debug rail ids parsed — the parser or the rail broke").toBeGreaterThan(5)
    expect(tabIds()).toContain("memory")
  })

  test("every rail id has exactly one CSS reveal rule, and vice versa", () => {
    expect([...cssRevealIds()].sort()).toEqual([...tabIds()].sort())
  })

  test("every panel's tag is selectable — a section no tab can reach is permanently hidden", () => {
    const rails = new Set(tabIds())
    expect(sectionIds().filter((id) => !rails.has(id))).toEqual([])
  })

  test("🔴 no panel is reached by a URL anchor — the click class that broke the app is gone", () => {
    const source = read("debug.tsx")
    expect(source).not.toMatch(/href="#debug/)
    expect(source).toContain("KobalteTabs")
    expect(source).toContain("setActiveTab")
  })
})
