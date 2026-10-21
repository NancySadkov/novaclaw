import { describe, expect, test } from "bun:test"
import { SESSION_ERROR_TEXT, type SessionErrorKey } from "@novaclaw/core/session/session-error"
import { HOST_I18N_KEYS, type UiI18nKey } from "@novaclaw/ui/context/i18n"
import { dict as en } from "./en"


type TaxonomyKeysAreHostKeys = SessionErrorKey extends UiI18nKey ? true : never
const taxonomyKeysAreHostKeys: TaxonomyKeysAreHostKeys = true

function placeholders(value: string): string[] {
  return [...value.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((match) => match[1]!).sort()
}

function sessionErrorKeysIn(dict: Record<string, unknown>) {
  return new Set(Object.keys(dict).filter((key) => key.startsWith("session.error.")))
}

const sorted = (values: Iterable<string>) => [...values].sort()

const INTERPOLATING = {
  "session.error.gatewayTimeout": ["status"],
  "session.error.offlineBlockedEndpoint": ["endpoint"],
  "session.error.transportEndpoint": ["endpoint"],
} as const

describe("session error taxonomy ↔ i18n", () => {
  test("every key the taxonomy returns exists in en.ts, and en.ts holds no orphan", () => {
    const keys = Object.keys(SESSION_ERROR_TEXT)
    expect(keys.length, "the taxonomy declares no keys — the import is wrong").toBeGreaterThan(0)
    expect(sorted(sessionErrorKeysIn(en))).toEqual(sorted(keys))
  })

  test("the taxonomy's English fallback text matches en.ts word for word", () => {
    for (const [key, text] of Object.entries(SESSION_ERROR_TEXT)) expect(en[key as keyof typeof en], key).toBe(text)
  })

  test("packages/ui's declared host keys are exactly the taxonomy's keys", () => {
    expect(sorted(HOST_I18N_KEYS)).toEqual(sorted(Object.keys(SESSION_ERROR_TEXT)))
    for (const key of HOST_I18N_KEYS) expect(typeof en[key], `${key} is declared host-provided`).toBe("string")
    expect(taxonomyKeysAreHostKeys).toBe(true)
  })

  test("only declared arms interpolate, with their exact structured parameter", () => {
    for (const key of sessionErrorKeysIn(en)) {
      const expected = key in INTERPOLATING ? [...INTERPOLATING[key as keyof typeof INTERPOLATING]] : []
      expect(placeholders(en[key as keyof typeof en]), key).toEqual(expected)
    }
    for (const key of Object.keys(INTERPOLATING)) expect(sessionErrorKeysIn(en).has(key), key).toBe(true)
  })
})
