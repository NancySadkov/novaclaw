import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const source = readFileSync(path.join(import.meta.dir, "settings-screen.tsx"), "utf8")

const listBody = () => {
  const start = source.indexOf("<TabsV2.List")
  const end = source.indexOf("</TabsV2.List>")
  expect(start, "TabsV2.List opening tag").toBeGreaterThan(-1)
  expect(end, "TabsV2.List closing tag").toBeGreaterThan(start)
  return source.slice(start, end)
}

const values = (pattern: RegExp) => [...source.matchAll(pattern)].map((match) => match[1]!)

describe("the settings screen keeps panels out of the tab rail", () => {
  test("🔴 no TabsV2.Content is written inside TabsV2.List", () => {
    expect(listBody()).not.toContain("TabsV2.Content")
  })

  test("every trigger has a panel, and every panel has a trigger", () => {
    const triggers = values(/<TabsV2\.Trigger value="([^"]+)"/g)
    const panels = values(/<TabsV2\.Content value="([^"]+)"/g)
    expect(triggers.length).toBeGreaterThan(0)
    expect([...panels].sort()).toEqual([...triggers].sort())
  })

  test("a tab hidden by expertise hides BOTH halves, or the rail and the panel disagree", () => {
    const block = source.slice(source.indexOf("const TAB_LEVELS"), source.indexOf("export const SettingsScreen"))
    const gated = [...block.matchAll(/^\s*"?([a-z-]+)"?:\s*"(?:advanced|developer)"/gm)].map((match) => match[1]!)
    expect(gated.length).toBeGreaterThan(0)

    for (const tab of gated) {
      const guards = values(new RegExp(`tabVisible\\("(${tab})"\\)`, "g"))
      expect(guards.length, `tabVisible("${tab}") guards`).toBe(2)
    }
  })
})
