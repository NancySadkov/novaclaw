import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { dict as en } from "./en"


const t = en as Record<string, string>
const SETTINGS_SRC = path.join(import.meta.dir, "..", "components", "settings-v2")
const COMPONENTS_SRC = path.join(import.meta.dir, "..", "components")

const SPLIT = [
  "settings.storage.instanceHome",
  "settings.computer.display",
  "settings.computer.windows",
  "settings.general.row.health",
  "settings.recovery.row.resetUi",
  "settings.recovery.row.snapshots",
  "settings.confinement.probe",
  "settings.operator.shared",
  "settings.storage.logs.level",
]

const SPLIT_DESC = [
  "settings.models.config.apiPath",
  "settings.models.config.apiKey",
  "settings.models.config.thinkingBudget",
]

const pairs = [
  ...SPLIT.map((base) => ({ base, desc: `${base}.description`, hint: `${base}.description.more` })),
  ...SPLIT_DESC.map((base) => ({ base, desc: `${base}.desc`, hint: `${base}.desc.more` })),
]

describe("settings row copy stays scannable", () => {
  test("🔴 every split row's description is one short line", () => {
    const long = pairs.filter((p) => (t[p.desc] ?? "").length > 90).map((p) => `${p.desc} = ${t[p.desc]?.length}`)
    expect(long).toEqual([])
  })

  test("…and each one still has its hint", () => {
    const absent = pairs.filter((p) => typeof t[p.hint] !== "string").map((p) => p.hint)
    expect(absent).toEqual([])
  })

  test("🔴 the detail was MOVED, not deleted", () => {
    const thin = pairs
      .filter((p) => (t[p.hint] ?? "").length < 40)
      .map((p) => `${p.hint} is only ${(t[p.hint] ?? "").length} chars`)
    expect(thin).toEqual([])
  })

  test("🔴 nothing on a settings screen renders as a RAW KEY", () => {
    const files = fs
      .readdirSync(SETTINGS_SRC, { recursive: true, encoding: "utf8" })
      .filter((f) => typeof f === "string" && f.endsWith(".tsx"))
    const missing: string[] = []
    let sites = 0
    for (const f of files) {
      const src = fs.readFileSync(path.join(SETTINGS_SRC, f), "utf8")
      for (const m of src.matchAll(/(?:language\.|\b)t\("(settings\.[^"{}]+|officer\.[^"{}]+|policies\.[^"{}]+)"\)/g)) {
        sites += 1
        if (typeof t[m[1]!] !== "string") missing.push(`${f}: ${m[1]}`)
      }
    }
    expect(sites).toBeGreaterThan(200)
    expect(missing).toEqual([])
  })

  test("🔴 every `.more` string is reachable through the explain affordance", () => {
    const files = fs
      .readdirSync(COMPONENTS_SRC, { recursive: true, encoding: "utf8" })
      .filter((f) => typeof f === "string" && f.endsWith(".tsx"))
    const rendered = new Set<string>()
    for (const f of files)
      for (const m of fs
        .readFileSync(path.join(COMPONENTS_SRC, f), "utf8")
        .matchAll(/(?:language\.|\b)t\("([^"{}]+\.more)"[,)]/g))
        rendered.add(m[1]!)
    const englishMore = Object.keys(t).filter((key) => key.endsWith(".more"))
    expect(englishMore.length).toBeGreaterThan(10)
    const unreachable = englishMore.filter((key) => !rendered.has(key))
    expect(unreachable).toEqual([])
  })
})
