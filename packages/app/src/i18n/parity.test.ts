import { describe, expect, test } from "bun:test"
import { dict as en } from "./en"
import { dict as br } from "./br"
import { dict as de } from "./de"
import { dict as es } from "./es"
import { dict as fr } from "./fr"
import { dict as ja } from "./ja"
import { dict as ko } from "./ko"
import { dict as zh } from "./zh"
import { dict as zht } from "./zht"
import { EXTRA_PLURAL_CATEGORIES, pluralGroups } from "./resolve"
import { dict as uiEn } from "@novaclaw/ui/i18n/en"
import { dict as uiBr } from "@novaclaw/ui/i18n/br"
import { dict as uiDe } from "@novaclaw/ui/i18n/de"
import { dict as uiEs } from "@novaclaw/ui/i18n/es"
import { dict as uiFr } from "@novaclaw/ui/i18n/fr"
import { dict as uiJa } from "@novaclaw/ui/i18n/ja"
import { dict as uiKo } from "@novaclaw/ui/i18n/ko"
import { dict as uiZh } from "@novaclaw/ui/i18n/zh"
import { dict as uiZht } from "@novaclaw/ui/i18n/zht"


type Dict = Record<string, unknown>

const APP_LOCALES: ReadonlyArray<readonly [string, Dict]> = [
  ["br", br],
  ["de", de],
  ["es", es],
  ["fr", fr],
  ["ja", ja],
  ["ko", ko],
  ["zh", zh],
  ["zht", zht],
]

const UI_LOCALES: ReadonlyArray<readonly [string, Dict]> = [
  ["br", uiBr],
  ["de", uiDe],
  ["es", uiEs],
  ["fr", uiFr],
  ["ja", uiJa],
  ["ko", uiKo],
  ["zh", uiZh],
  ["zht", uiZht],
]

const FAMILIES: ReadonlyArray<readonly [string, Dict, ReadonlyArray<readonly [string, Dict]>]> = [
  ["app", en, APP_LOCALES],
  ["ui", uiEn, UI_LOCALES],
]

function placeholders(value: string): Set<string> {
  const out = new Set<string>()
  for (const match of value.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)) out.add(match[1]!)
  return out
}

function siblingGroup(key: string): string {
  const cut = key.lastIndexOf(".")
  return cut === -1 ? key : key.slice(0, cut)
}

function baseKeyResolver(base: Dict): (key: string) => string | undefined {
  const groups = pluralGroups(base)
  return (key) => {
    if (key in base) return key
    const cut = key.lastIndexOf(".")
    if (cut === -1) return undefined
    const category = key.slice(cut + 1)
    if (!(EXTRA_PLURAL_CATEGORIES as readonly string[]).includes(category)) return undefined
    const group = key.slice(0, cut)
    return groups.has(group) ? `${group}.other` : undefined
  }
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x))
const show = (set: ReadonlySet<string>) => (set.size === 0 ? "none" : [...set].sort().join(","))

interface Report {
  readonly extra: string[]
  readonly shape: string[]
  readonly placeholder: string[]
  readonly missing: number
  readonly translated: number
  readonly moves: number
}

function compare(base: Dict, locale: Dict): Report {
  const baseKeys = Object.keys(base)
  const localeKeys = Object.keys(locale)
  const extra: string[] = []
  const shape: string[] = []
  const placeholder: string[] = []
  const baseKeyFor = baseKeyResolver(base)

  for (const key of localeKeys) {
    if (baseKeyFor(key) === undefined) extra.push(key)
    else if (typeof locale[key] !== "string") shape.push(`${key} is ${typeof locale[key]}, expected string`)
  }

  const shared = localeKeys.filter((key) => {
    const twin = baseKeyFor(key)
    return twin !== undefined && typeof locale[key] === "string" && typeof base[twin] === "string"
  })
  const groups = new Map<string, string[]>()
  for (const key of shared) {
    const group = siblingGroup(key)
    const bucket = groups.get(group)
    if (bucket) bucket.push(key)
    else groups.set(group, [key])
  }
  let moves = 0
  for (const [group, keys] of groups) {
    const baseSet = new Set<string>()
    const localeSet = new Set<string>()
    for (const key of keys) {
      for (const name of placeholders(base[baseKeyFor(key)!] as string)) baseSet.add(name)
      for (const name of placeholders(locale[key] as string)) localeSet.add(name)
    }
    if (!sameSet(baseSet, localeSet))
      placeholder.push(`${group}.* — en {{${show(baseSet)}}} vs locale {{${show(localeSet)}}}`)
    else if (
      keys.some((key) => !sameSet(placeholders(base[baseKeyFor(key)!] as string), placeholders(locale[key] as string)))
    )
      moves++
  }

  return {
    extra,
    shape,
    placeholder,
    missing: baseKeys.filter((key) => !(key in locale)).length,
    translated: shared.length,
    moves,
  }
}

describe("i18n parity", () => {
  describe("rule 1 — the plural-category exemption", () => {
    const BASE = { "x.one": "{{count}} item", "x.other": "{{count}} items", "y.other": "Other" }

    test("a locale may carry the CLDR categories its language has and en does not", () => {
      const report = compare(BASE, {
        "x.one": "{{count}} штука",
        "x.few": "{{count}} штуки",
        "x.many": "{{count}} штук",
      })
      expect({ extra: report.extra, placeholder: report.placeholder }).toEqual({ extra: [], placeholder: [] })
    })

    test("an extra category is still subject to rule 4", () => {
      expect(compare(BASE, { "x.few": "штуки" }).placeholder).not.toEqual([])
      expect(compare(BASE, { "x.few": "{{count}} штуки" }).placeholder).toEqual([])
    })

    test("the exemption does not excuse a typo, or a category under a non-plural group", () => {
      expect(compare(BASE, { "x.fwe": "oops" }).extra).toEqual(["x.fwe"])
      expect(compare(BASE, { "y.few": "oops" }).extra).toEqual(["y.few"])
    })
  })

  for (const [family, base, locales] of FAMILIES) {
    describe(family, () => {
      test("`en` itself is a flat map of strings", () => {
        const bad = Object.entries(base)
          .filter(([, value]) => typeof value !== "string")
          .map(([key]) => key)
        expect(bad).toEqual([])
      })

      for (const [name, dict] of locales) {
        test(`${name}: no key absent from en, no non-string value`, () => {
          const report = compare(base, dict)
          expect({ extra: report.extra, shape: report.shape }).toEqual({ extra: [], shape: [] })
        })

        test(`${name}: interpolation placeholders agree with en`, () => {
          expect(compare(base, dict).placeholder).toEqual([])
        })
      }

      test("translation coverage (report only — missing keys are legal)", () => {
        const total = Object.keys(base).length
        const lines = locales.map(([name, dict]) => {
          const report = compare(base, dict)
          const pct = ((report.translated / total) * 100).toFixed(1)
          const moved = report.moves > 0 ? `  moved=${report.moves}` : ""
          return `  ${name.padEnd(4)} ${String(report.translated).padStart(5)}/${total}  ${pct.padStart(5)}%  missing=${String(report.missing).padStart(5)}${moved}`
        })
        console.log(`\ni18n coverage — ${family} (${total} keys in en)\n${lines.join("\n")}`)
        expect(lines.length).toBe(locales.length)
      })

      test("no locale passes an English sentence off as a translation", () => {
        const isSentence = (value: string) => value.trim().split(/\s+/).length >= 3
        const sentences = Object.entries(base).filter(
          ([, value]) => typeof value === "string" && isSentence(value),
        ).length
        expect(sentences, `no multi-word copy in ${family}/en — has the shape test rotted?`).toBeGreaterThan(20)

        const offenders: string[] = []
        for (const [name, dict] of locales) {
          const values = Object.entries(dict).filter(([key, value]) => typeof value === "string" && key in base)
          const translated = values.filter(([key, value]) => value !== base[key]).length
          if (translated * 2 < values.length) continue
          for (const [key, value] of values)
            if (value === base[key] && isSentence(value as string))
              offenders.push(`${name}.ts leaves ${key} in English: ${JSON.stringify(value)}`)
        }
        expect(offenders, "translate each line below, or delete the key so it counts as backlog").toEqual([])
      })
    })
  }

  test("non-English locales translate the targeted unseen-session keys", () => {
    for (const [name, dict] of APP_LOCALES) {
      for (const key of ["command.session.previous.unseen", "command.session.next.unseen"] as const) {
        expect(typeof dict[key], `${name} ${key}`).toBe("string")
        expect(dict[key], `${name} ${key}`).not.toBe(en[key])
      }
    }
  })

  test("non-English locales translate every session-fault headline", () => {
    const keys = Object.keys(en).filter((key) => key.startsWith("session.error."))
    expect(keys.length, "no session.error.* keys in en — has the taxonomy moved?").toBeGreaterThan(0)
    const untranslated: string[] = []
    for (const [name, dict] of APP_LOCALES) {
      for (const key of keys) {
        const value = dict[key]
        if (typeof value !== "string") untranslated.push(`${name}.ts is missing ${key}`)
        else if (value === en[key as keyof typeof en]) untranslated.push(`${name}.ts leaves ${key} in English`)
      }
    }
    expect(untranslated, "add a real translation for each line below, in that locale's bundle").toEqual([])
  })

  test("non-English locales translate every Home tile", () => {
    const keys = Object.keys(en).filter((key) => key.startsWith("home.app."))
    expect(keys.length, "no home.app.* keys in en — have the tiles moved?").toBeGreaterThan(0)
    const problems: string[] = []
    for (const [name, dict] of APP_LOCALES) {
      for (const key of keys) {
        const value = dict[key]
        if (typeof value !== "string") problems.push(`${name}.ts is missing ${key}`)
        else if (key.endsWith(".subtitle") && value === en[key as keyof typeof en])
          problems.push(`${name}.ts leaves ${key} in English`)
      }
    }
    expect(problems, "translate each line below in that locale's bundle").toEqual([])
  })
})
