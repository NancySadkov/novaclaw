import { describe, expect, test } from "bun:test"
import { LOCALES, build } from "./index"
import { LOCALES as SHARED_LOCALES, normalizeLocale } from "@novaclaw/schema/locale"


describe("the desktop shell speaks every language the app offers", () => {
  test("the locale table is the shared one, not a copy", () => {
    expect(LOCALES).toBe(SHARED_LOCALES)
    expect(LOCALES).toEqual(["en", "de", "zh", "zht", "ja", "ko", "fr", "br", "es"])
    for (const value of ["ar", "ru", "da", "nl", "unknown"]) expect(normalizeLocale(value)).toBe("en")
  })

  test("every non-English locale translates a substantial share of the shell", async () => {
    const en = (await build("en")) as Record<string, string>
    const keys = Object.keys(en)
    expect(keys.length, "the English dictionary is empty — this test is measuring nothing").toBeGreaterThan(500)

    const thin: string[] = []
    for (const locale of LOCALES) {
      if (locale === "en") continue
      const dict = (await build(locale)) as Record<string, string>
      const translated = keys.filter((key) => dict[key] !== en[key]).length
      if (translated < 100) thin.push(`${locale} (${translated} of ${keys.length})`)
    }
    expect(
      thin,
      "a locale the language picker offers renders the desktop shell in English. Either give it a " +
        "dictionary or take it out of the picker — silently ignoring the user's choice is neither.",
    ).toEqual([])
  })

  test("`build` is total — an unknown locale cannot silently take another language's dictionary", async () => {
    await expect(build("nonexistent" as never)).rejects.toThrow()
  })
})
