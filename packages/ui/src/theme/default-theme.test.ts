import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { DEFAULT_THEME_ID, LEGACY_THEME_IDS, normalizeThemeId } from "./default-theme"
import novaThemeJson from "./themes/nova.json"
import { resolveThemeVariant } from "./resolve"
import { resolveThemeVariantV2 } from "./v2/resolve"
import type { DesktopTheme } from "./types"

const THEMES_DIR = join(import.meta.dir, "themes")
const REPO_ROOT = resolve(import.meta.dir, "../../../..")

function themeFile(id: string) {
  return JSON.parse(readFileSync(join(THEMES_DIR, `${id}.json`), "utf8")) as { id?: string; name?: string }
}

function themeIds() {
  return readdirSync(THEMES_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length))
}

describe("the brand default theme", () => {
  test("is nova, and nova is a real theme file whose own id and name agree", () => {
    expect(DEFAULT_THEME_ID).toBe("nova")
    const theme = themeFile(DEFAULT_THEME_ID)
    expect(theme.id).toBe(DEFAULT_THEME_ID)
    expect(theme.name).toBe("Nova")
  })

  test("every theme file's id field matches its filename", () => {
    const mismatched = themeIds()
      .map((id) => ({ id, declared: themeFile(id).id }))
      .filter((t) => t.declared !== t.id)
    expect(mismatched).toEqual([])
  })

  test("resolves through both token pipelines, including the token the desktop window needs", () => {
    const theme = novaThemeJson as DesktopTheme
    for (const [variant, isDark] of [
      [theme.light, false],
      [theme.dark, true],
    ] as const) {
      const tokens = resolveThemeVariant(variant, isDark)
      expect(tokens["background-base"]).toMatch(/^#[0-9a-f]{6}$/i)
      expect(Object.keys(tokens).length).toBeGreaterThan(200)
      expect(Object.keys(resolveThemeVariantV2(variant, isDark)).length).toBeGreaterThan(150)
    }
  })
})

const SHIPPED_LEGACY_IDS = ["oc-1", "oc-2"]

describe("legacy theme id migration", () => {
  test("every id that ever shipped resolves to the default", () => {
    for (const legacy of SHIPPED_LEGACY_IDS) {
      expect(normalizeThemeId(legacy)).toBe(DEFAULT_THEME_ID)
    }
  })

  test("the declared legacy list covers every shipped id and nothing that is not a migration", () => {
    expect([...LEGACY_THEME_IDS].sort()).toEqual([...SHIPPED_LEGACY_IDS].sort())
    for (const legacy of LEGACY_THEME_IDS) {
      expect(normalizeThemeId(legacy)).toBe(DEFAULT_THEME_ID)
    }
  })

  test("no legacy id is still a shipped theme file", () => {
    const shipped = new Set(themeIds())
    for (const legacy of SHIPPED_LEGACY_IDS) {
      expect(shipped.has(legacy)).toBe(false)
    }
  })

  test("a live theme id passes through untouched", () => {
    for (const id of themeIds()) expect(normalizeThemeId(id)).toBe(id)
  })

  test("absent ids stay absent, so callers can tell 'nothing stored' from 'stored something unknown'", () => {
    expect(normalizeThemeId(null)).toBeNull()
    expect(normalizeThemeId(undefined)).toBeUndefined()
    expect(normalizeThemeId("")).toBe("")
  })

  test("an unknown id is not rewritten, and Object.prototype keys are not a back door", () => {
    expect(normalizeThemeId("dracula-but-typoed")).toBe("dracula-but-typoed")
    expect(normalizeThemeId("constructor")).toBe("constructor")
    expect(normalizeThemeId("__proto__")).toBe("__proto__")
  })
})


const SCAN_ROOTS = [
  "packages/ui/src",
  "packages/ui/script",
  "packages/app/src",
  "packages/app/public",
  "packages/desktop/src",
  "packages/session-ui/src",
  "packages/core/src",
]
const LEGACY_ID_PATTERN = "\\boc-[12]\\b"

const LEDGER: { path: string; why: string }[] = [
  {
    path: "packages/ui/src/theme/default-theme.ts",
    why: "by design — it IS the migration table; LEGACY_THEME_IDS is append-only",
  },
  {
    path: "packages/ui/src/theme/default-theme.test.ts",
    why: "by design — this ledger",
  },
  {
    path: "packages/app/src/theme-preload.test.ts",
    why: "by design — it exercises the preload's own legacy migration",
  },
  {
    path: "packages/app/public/oc-theme-preload.js",
    why:
      "by design — it is the first-paint script's own copy of the migration. It runs before any module " +
      "loads, so it cannot import LEGACY_THEME_IDS and must name both legacy ids as literals to map " +
      "them onto the brand default. This row can never be removed while the migration is owed; it " +
      "shrinks only when LEGACY_THEME_IDS itself is retired.",
  },
]

let scanned: string[] | undefined

function filesNamingALegacyId() {
  if (scanned) return scanned
  const res = spawnSync("git", ["grep", "-liE", LEGACY_ID_PATTERN, "--", ...SCAN_ROOTS], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  })
  if (res.error) throw res.error
  if (res.status !== 0 && res.status !== 1) {
    throw new Error(`git grep failed (status ${res.status}): ${res.stderr?.trim() || "no stderr"}`)
  }
  scanned = res.stdout
    .split("\n")
    .map((l) => l.trim().replaceAll("\\", "/"))
    .filter(Boolean)
    .sort()
  return scanned
}

describe("pre-detachment theme ids stay retired", () => {
  test("no source file outside the ledger names oc-1 or oc-2", () => {
    const ledgered = new Set(LEDGER.map((e) => e.path))
    const unexpected = filesNamingALegacyId().filter((f) => !ledgered.has(f))
    expect(unexpected).toEqual([])
  })

  test("every ledger row is still real, so the list can only shrink", () => {
    const found = new Set(filesNamingALegacyId())
    const stale = LEDGER.filter((e) => !found.has(e.path)).map((e) => e.path)
    expect(stale).toEqual([])
  })

  test("the scan is not vacuous — it finds the file that defines the legacy ids", () => {
    expect(filesNamingALegacyId()).toContain("packages/ui/src/theme/default-theme.ts")
  })
})
