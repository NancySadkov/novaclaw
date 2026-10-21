import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dict as en } from "@/i18n/en"
import {
  appLabelKey,
  appName,
  appSubtitle,
  BUILTIN_APP_LABELS,
  hasAppLabel,
  legibleAppName,
  nameFromId,
  type BuiltinAppId,
  type Translate,
} from "./app-label"
import { registerApp, registeredApps, unregisterApp } from "./registry"


function translator(dict: Record<string, string>) {
  const asked: string[] = []
  const t: Translate = (key) => {
    asked.push(key)
    return dict[key] as string
  }
  return { t, asked }
}

const merged = (locale: Record<string, string>) => ({ ...(en as Record<string, string>), ...locale })

const BUILTIN_IDS = Object.keys(BUILTIN_APP_LABELS) as BuiltinAppId[]

describe("home tile labels", () => {
  describe("every built-in tile is translatable", () => {
    test("each built-in has both `home.app.<id>.*` keys in en, byte-identical to its fallback", () => {
      const wrong: string[] = []
      for (const id of BUILTIN_IDS) {
        for (const field of ["name", "subtitle"] as const) {
          const key = appLabelKey(id, field)
          const shipped = (en as Record<string, string>)[key]
          const fallback = BUILTIN_APP_LABELS[id][field]
          if (shipped === undefined) wrong.push(`${key} missing from en`)
          else if (shipped !== fallback)
            wrong.push(`${key}: en ${JSON.stringify(shipped)} !== fallback ${JSON.stringify(fallback)}`)
        }
      }
      expect(wrong).toEqual([])
    })

    test("every `home.app.*` key in en belongs to a built-in tile", () => {
      const ids = new Set<string>(BUILTIN_IDS)
      const orphans = Object.keys(en)
        .filter((key) => key.startsWith("home.app."))
        .filter((key) => !ids.has(key.split(".")[2] ?? ""))
      expect(orphans).toEqual([])
    })

    test("every built-in tile ships both label keys", () => {
      const missing = BUILTIN_IDS.flatMap((id) =>
        (["name", "subtitle"] as const)
          .map((field) => appLabelKey(id, field))
          .filter((key) => !(key in (en as Record<string, string>))),
      )
      expect(missing).toEqual([])
    })

    test("the label table's ids are exactly the ids builtins.tsx registers", () => {
      const source = readFileSync(new URL("./builtins.tsx", import.meta.url), "utf8")
      const registered = [...source.matchAll(/^\s+id: "([^"]+)",$/gm)].map((match) => match[1]!)
      expect(registered.length).toBeGreaterThan(0)
      expect([...new Set(registered)].sort()).toEqual([...BUILTIN_IDS].sort())
    })
  })

  describe("resolution", () => {
    test("a built-in renders the active locale's text", () => {
      const { t } = translator(merged({ "home.app.contacts.name": "Задачи", "home.app.contacts.subtitle": "Ваши задачи" }))
      expect(appName(t, "contacts", BUILTIN_APP_LABELS.contacts.name)).toBe("Задачи")
      expect(appSubtitle(t, "contacts", BUILTIN_APP_LABELS.contacts.subtitle)).toBe("Ваши задачи")
    })

    test("a locale that has not translated the tile falls back to English, not to a key", () => {
      const { t } = translator(merged({}))
      expect(appName(t, "contacts", BUILTIN_APP_LABELS.contacts.name)).toBe("Contacts")
      expect(appSubtitle(t, "models", BUILTIN_APP_LABELS.models.subtitle)).toBe(
        "Add, enable and tune the models this instance can run",
      )
    })

    test("a blank translation does not blank the tile", () => {
      const { t } = translator(merged({ "home.app.models.name": "   ", "home.app.models.subtitle": "" }))
      expect(appName(t, "models", "Models")).toBe("Models")
      expect(appSubtitle(t, "models", "Add, enable and tune the models this instance can run")).toBe(
        "Add, enable and tune the models this instance can run",
      )
    })
  })

  describe("an app we did not write", () => {
    test("keeps its own label with no key in any bundle — and the translator is never asked", () => {
      const { t, asked } = translator(merged({}))
      expect(hasAppLabel("stock-prices", "name")).toBe(false)
      expect(appName(t, "stock-prices", "Stock Prices")).toBe("Stock Prices")
      expect(appSubtitle(t, "stock-prices", "Watch a ticker")).toBe("Watch a ticker")
      expect(asked).toEqual([])
    })

    test("starts translating for free the day someone contributes a key for it", () => {
      const { t } = translator(merged({ "home.app.contacts.name": "Görevler" }))
      expect(appName(t, "contacts", "Tasks")).toBe("Görevler")
    })

    test("a title that is really an i18n key degrades to a legible name, never renders raw", () => {
      const { t } = translator(merged({}))
      expect(appName(t, "stock-prices", "home.app.stock-prices.name")).toBe("Stock prices")
      expect(appName(t, "my_widget", "")).toBe("My widget")
      expect(appName(t, "my_widget", undefined)).toBe("My widget")
    })

    test("a subtitle is allowed to be absent — it is not invented from the id", () => {
      const { t } = translator(merged({}))
      expect(appSubtitle(t, "stock-prices", undefined)).toBeUndefined()
      expect(appSubtitle(t, "stock-prices", "   ")).toBeUndefined()
    })

    test("legibility is not vandalism: real titles that merely contain dots survive", () => {
      expect(legibleAppName("runtime", "Node.js")).toBe("Node.js")
      expect(legibleAppName("tools", "v2.1.0 tools")).toBe("v2.1.0 tools")
      expect(legibleAppName("x", "Ask.Me.Anything")).toBe("Ask.Me.Anything")
      expect(legibleAppName("x", "home.app.x.name")).toBe("X")
      expect(nameFromId("")).toBe("App")
    })
  })

  describe("registerApp guards the seam", () => {
    const base = { icon: "cpu", accent: "#123456", source: "plugin", open: () => {} } as const
    const find = (id: string) => registeredApps().find((app) => app.id === id)

    test("a key-shaped or blank title is replaced before it can reach a tile", () => {
      registerApp({ ...base, id: "keyish", title: "home.app.keyish.name" })
      registerApp({ ...base, id: "blank", title: "  " })
      registerApp({ ...base, id: "fine", title: "Weather Radar" })
      try {
        expect(find("keyish")?.title).toBe("Keyish")
        expect(find("blank")?.title).toBe("Blank")
        expect(find("fine")?.title).toBe("Weather Radar")
      } finally {
        for (const id of ["keyish", "blank", "fine"]) unregisterApp(id)
      }
      expect(find("fine")).toBeUndefined()
    })

    test("no tile anywhere can end up displaying a bare i18n key", () => {
      const { t } = translator(merged({}))
      const ids = [...BUILTIN_IDS, "stock-prices", "a.b.c", "", "weird__id"]
      for (const id of ids) {
        const name = appName(t, id, `home.app.${id}.name`)
        expect(name.startsWith("home.app.")).toBe(false)
        expect(name.trim()).not.toBe("")
      }
    })
  })
})
