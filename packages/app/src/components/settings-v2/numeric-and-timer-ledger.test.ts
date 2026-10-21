import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { stripComments } from "@/utils/strip-comments"


const DIR = import.meta.dir
const NUMBER_FIELD = "parts/number-field.tsx"

const RAW_NUMBER_BOXES: Record<string, number> = {
  "officer-messengers.tsx": 1,
}

const UNOWNED_TIMERS: Record<string, number> = {
  "identity.tsx": 2,
}

function panels(): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.endsWith(".tsx")) continue
      out.push({ name: relative(DIR, full).split("\\").join("/"), text: stripComments(readFileSync(full, "utf8")) })
    }
  }
  walk(resolve(DIR))
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

describe("settings panels — the hand-rolled number box", () => {
  test("only the shared field builds one, and the remaining population only shrinks", () => {
    const found: Record<string, number> = {}
    for (const panel of panels()) {
      if (panel.name === NUMBER_FIELD) continue
      const n = count(panel.text, /type="number"/g)
      if (n > 0) found[panel.name] = n
    }
    expect(found).toEqual(RAW_NUMBER_BOXES)
  })

  test("the shared field is real, and it commits on change only", () => {
    const field = panels().find((p) => p.name === NUMBER_FIELD)
    expect(field).toBeDefined()
    expect(count(field!.text, /onChange=/g)).toBe(1)
    expect(count(field!.text, /onInput=/g)).toBe(0)
  })

  test("the one raw number box is a local dialog draft and uses the shared refusal parser", () => {
    const messenger = panels().find((p) => p.name === "officer-messengers.tsx")
    expect(messenger).toBeDefined()
    expect(messenger!.text).toContain("parseSettingsNumber(cps(), { min: PACE_MIN, max: PACE_MAX })")
    expect(messenger!.text).toContain('setError(language.t("settings.field.number.range"')
  })
})

describe("settings panels — a timer nobody can cancel", () => {
  test("a file that schedules work registers a cleanup, and the exceptions only shrink", () => {
    const found: Record<string, number> = {}
    for (const panel of panels()) {
      if (/\bonCleanup\s*\(/.test(panel.text)) continue
      const n = count(panel.text, /\b(?:setTimeout|setInterval)\s*\(/g)
      if (n > 0) found[panel.name] = n
    }
    expect(found).toEqual(UNOWNED_TIMERS)
  })

  test("the Appearance panel's sound demo is owned, and the panel actually builds one", () => {
    const appearance = panels().find((p) => p.name === "appearance.tsx")
    expect(appearance).toBeDefined()
    const text = appearance!.text
    const factory = text.slice(text.indexOf("createDemoSound = ()"), text.indexOf("const FONT_CUSTOM"))
    expect(factory).toContain("onCleanup(stop)")
    expect(count(text, /\bsetTimeout\s*\(/g)).toBe(count(factory, /\bsetTimeout\s*\(/g))
    const panel = text.slice(text.indexOf("export const SettingsAppearanceV2"))
    expect(panel).toContain("createDemoSound()")
  })
})
