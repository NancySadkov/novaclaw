import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const TITLEBAR = readFileSync(path.resolve(import.meta.dir, "titlebar.tsx"), "utf8")

const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "")

function reconciliationEffect(): string {
  const start = code(TITLEBAR).indexOf("createEffect(() => {\n          const route = layout.route()")
  expect(start, "the route-reconciliation effect has moved — re-derive this anchor").toBeGreaterThan(0)
  return code(TITLEBAR).slice(start, start + 4000)
}

describe("the route→tab reconciliation cannot re-enter itself", () => {
  test("🔴 every addSessionTab in the effect is preceded by a one-shot guard", () => {
    const body = reconciliationEffect()
    const writes = [...body.matchAll(/addSessionTab\(/g)]
    expect(writes.length, "no addSessionTab found in the effect — re-derive this anchor").toBeGreaterThan(0)
    for (const write of writes) {
      const before = body.slice(0, write.index)
      expect(
        before,
        "an addSessionTab is not guarded by the one-shot check, so the effect re-enters itself",
      ).toMatch(/if \(seenRoutes\.has\([A-Za-z]+\)\) return\s*\n\s*seenRoutes\.add\(/)
    }
  })

  test("the guard set is declared, and it is per-route rather than a single boolean", () => {
    const body = reconciliationEffect()
    expect(body).toContain("seenRoutes")
    const keys = [...body.matchAll(/const (\w+Key) = `(agent|session):\$\{/g)].map((m) => m[2])
    expect(new Set(keys), "both the officer and the session branch must be guarded").toEqual(
      new Set(["agent", "session"]),
    )
  })

  test("the guard is checked BEFORE the write, never after", () => {
    const body = reconciliationEffect()
    for (const write of body.matchAll(/addSessionTab\(/g)) {
      const before = body.slice(0, write.index)
      const lastCheck = before.lastIndexOf("if (seenRoutes.has(")
      const lastAdd = before.lastIndexOf("seenRoutes.add(")
      expect(lastCheck, "the guard must exist before the write").toBeGreaterThan(-1)
      expect(lastAdd, "the guard must record the route before the write").toBeGreaterThan(-1)
      expect(lastCheck, "the check must come before the add").toBeLessThan(lastAdd)
      expect(lastAdd, "the record must come before the write").toBeLessThan(write.index)
    }
  })

  test("the other writers on this path stay guarded by VALUE, so they no-op when nothing changed", () => {
    const tabs = readFileSync(path.resolve(import.meta.dir, "..", "context", "tabs.tsx"), "utf8")
    const src = code(tabs)
    expect(src, "remember must compare before writing, or it re-triggers its own reader").toMatch(
      /remember\(tab: Tab\) \{[^}]*if \(recentKey\(\) !== key\) setRecentKey\(key\)/,
    )
  })
})
