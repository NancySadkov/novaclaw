import { dict as en } from "@/i18n/en"
import { pluralKey, resolveTranslation } from "@/i18n/resolve"

export const languageStub = {
  t: (key: string, params?: Record<string, string | number | boolean>) => resolveTranslation(en, en, key, params),
  plural: (group: string, count: number, params?: Record<string, string | number | boolean>) =>
    resolveTranslation(en, en, pluralKey(en, "en", group, count), { ...params, count }),
  locale: () => "en",
  setLocale: () => {},
}
