import * as i18n from "@solid-primitives/i18n"
import { createEffect, createMemo, createResource } from "solid-js"
import { createStore } from "solid-js/store"
import { createSimpleContext } from "@novaclaw/ui/context"
import { Persist, persisted } from "@/utils/persist"
import { pluralKey, resolveTranslation } from "@/i18n/resolve"
import { dict as en } from "@/i18n/en"
import { dict as uiEn } from "@novaclaw/ui/i18n/en"
import { LOCALES, detectLocale, normalizeLocale, type Locale } from "@novaclaw/schema/locale"

export type { Locale }
export { LOCALES, detectLocale, normalizeLocale }

type RawDictionary = typeof en & typeof uiEn
type Dictionary = i18n.Flatten<RawDictionary>
type Source = { dict: Record<string, string> }

export type TranslationKey = keyof Dictionary

export type TranslationParams = Record<string, string | number | boolean>

export type Translator = (key: TranslationKey, params?: TranslationParams) => string

type BaseOf<K, Suffix extends string> = K extends `${infer B}.${Suffix}` ? B : never

export type PluralGroup = Extract<BaseOf<TranslationKey, "one">, BaseOf<TranslationKey, "other">>

export type Pluralize = (group: PluralGroup, count: number, params?: TranslationParams) => string

export function dynamicKey(key: string): TranslationKey {
  return key as TranslationKey
}

function cookie(locale: Locale) {
  return `oc_locale=${encodeURIComponent(locale)}; Path=/; Max-Age=31536000; SameSite=Lax`
}

const INTL: Record<Locale, string> = {
  en: "en",
  zh: "zh-Hans",
  zht: "zh-Hant",
  ko: "ko",
  de: "de",
  es: "es",
  fr: "fr",
  ja: "ja",
  br: "pt-BR",
}

const LABEL_KEY: Record<Locale, keyof Dictionary> = {
  en: "language.en",
  zh: "language.zh",
  zht: "language.zht",
  ko: "language.ko",
  de: "language.de",
  es: "language.es",
  fr: "language.fr",
  ja: "language.ja",
  br: "language.br",
}

const base = i18n.flatten({ ...en, ...uiEn })
const dicts = new Map<Locale, Dictionary>([["en", base]])

const merge = (app: Promise<Source>, ui: Promise<Source>) =>
  Promise.all([app, ui]).then(([a, b]) => ({ ...base, ...i18n.flatten({ ...a.dict, ...b.dict }) }) as Dictionary)

const loaders: Record<Exclude<Locale, "en">, () => Promise<Dictionary>> = {
  zh: () => merge(import("@/i18n/zh"), import("@novaclaw/ui/i18n/zh")),
  zht: () => merge(import("@/i18n/zht"), import("@novaclaw/ui/i18n/zht")),
  ko: () => merge(import("@/i18n/ko"), import("@novaclaw/ui/i18n/ko")),
  de: () => merge(import("@/i18n/de"), import("@novaclaw/ui/i18n/de")),
  es: () => merge(import("@/i18n/es"), import("@novaclaw/ui/i18n/es")),
  fr: () => merge(import("@/i18n/fr"), import("@novaclaw/ui/i18n/fr")),
  ja: () => merge(import("@/i18n/ja"), import("@novaclaw/ui/i18n/ja")),
  br: () => merge(import("@/i18n/br"), import("@novaclaw/ui/i18n/br")),
}

function loadDict(locale: Locale) {
  const hit = dicts.get(locale)
  if (hit) return Promise.resolve(hit)
  if (locale === "en") return Promise.resolve(base)
  const load = loaders[locale]
  return load().then((next: Dictionary) => {
    dicts.set(locale, next)
    return next
  })
}

export function loadLocaleDict(locale: Locale) {
  return loadDict(locale).then(() => undefined)
}

function readStoredLocale() {
  if (typeof localStorage !== "object") return
  try {
    const raw = localStorage.getItem("novaclaw.global.dat:language")
    if (!raw) return
    const next = JSON.parse(raw) as { locale?: string }
    if (typeof next?.locale !== "string") return
    return normalizeLocale(next.locale)
  } catch {
    return
  }
}

const warm = readStoredLocale() ?? detectLocale()
if (warm !== "en") void loadDict(warm)

export const {
  use: useLanguage,
  provider: LanguageProvider,
  context: LanguageContext,
} = createSimpleContext({
  name: "Language",
  gate: false,
  init: (props: { locale?: Locale }) => {
    const initial = props.locale ?? readStoredLocale() ?? detectLocale()
    const [store, setStore, _, ready] = persisted(
      Persist.global("language", ["language.v1"]),
      createStore({
        locale: initial,
      }),
    )

    const locale = createMemo<Locale>(() => normalizeLocale(store.locale))
    const intl = createMemo(() => INTL[locale()])

    const [dict] = createResource(locale, loadDict, {
      initialValue: dicts.get(initial) ?? base,
    })

    const active = () => dict() ?? base
    const translate = (key: string, params?: TranslationParams) => resolveTranslation(active(), base, key, params)

    const t: Translator = translate

    const plural: Pluralize = (group, count, params) =>
      translate(pluralKey(active(), intl(), group, count), { ...params, count })

    const label = (value: Locale) => t(LABEL_KEY[value])

    createEffect(() => {
      if (typeof document !== "object") return
      document.documentElement.lang = locale()
      document.cookie = cookie(locale())
    })

    return {
      ready,
      locale,
      intl,
      locales: LOCALES,
      label,
      t,
      plural,
      setLocale(next: Locale) {
        setStore("locale", normalizeLocale(next))
      },
    }
  },
})
