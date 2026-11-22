import * as i18n from "@solid-primitives/i18n"

import { dict as desktopEn } from "./en"
import { dict as desktopZh } from "./zh"
import { dict as desktopZht } from "./zht"
import { dict as desktopKo } from "./ko"
import { dict as desktopDe } from "./de"
import { dict as desktopEs } from "./es"
import { dict as desktopFr } from "./fr"
import { dict as desktopJa } from "./ja"
import { dict as desktopBr } from "./br"

import { dict as appEn } from "../../../../app/src/i18n/en"

import { LOCALES, detectLocale, type Locale } from "@novaclaw/schema/locale"

export type { Locale }
export { LOCALES }

type RawDictionary = typeof appEn & typeof desktopEn
type Dictionary = i18n.Flatten<RawDictionary>

function parseLocale(value: unknown): Locale | null {
  if (!value) return null
  if (typeof value !== "string") return null
  if ((LOCALES as readonly string[]).includes(value)) return value as Locale
  return null
}

function parseRecord(value: unknown) {
  if (!value || typeof value !== "object") return null
  if (Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function parseStored(value: unknown) {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

function pickLocale(value: unknown): Locale | null {
  const direct = parseLocale(value)
  if (direct) return direct

  const record = parseRecord(value)
  if (!record) return null

  return parseLocale(record.locale)
}

const base = i18n.flatten({ ...appEn, ...desktopEn })

type AppLocaleModule = { readonly dict: Record<string, string> }

const appOverlayLoaders: Record<Exclude<Locale, "en">, () => Promise<AppLocaleModule>> = {
  zh: () => import("../../../../app/src/i18n/zh"),
  zht: () => import("../../../../app/src/i18n/zht"),
  ko: () => import("../../../../app/src/i18n/ko"),
  de: () => import("../../../../app/src/i18n/de"),
  es: () => import("../../../../app/src/i18n/es"),
  fr: () => import("../../../../app/src/i18n/fr"),
  ja: () => import("../../../../app/src/i18n/ja"),
  br: () => import("../../../../app/src/i18n/br"),
}

const desktopOverlays: Record<Exclude<Locale, "en">, () => Dictionary> = {
  zh: () => ({ ...base, ...i18n.flatten(desktopZh) }),
  zht: () => ({ ...base, ...i18n.flatten(desktopZht) }),
  ko: () => ({ ...base, ...i18n.flatten(desktopKo) }),
  de: () => ({ ...base, ...i18n.flatten(desktopDe) }),
  es: () => ({ ...base, ...i18n.flatten(desktopEs) }),
  fr: () => ({ ...base, ...i18n.flatten(desktopFr) }),
  ja: () => ({ ...base, ...i18n.flatten(desktopJa) }),
  br: () => ({ ...base, ...i18n.flatten(desktopBr) }),
}

export async function build(locale: Locale): Promise<Dictionary> {
  if (locale === "en") return base
  const app = await appOverlayLoaders[locale]()
  return { ...desktopOverlays[locale](), ...i18n.flatten(app.dict) }
}

const state = {
  locale: detectLocale(),
  dict: base as Dictionary,
  init: undefined as Promise<Locale> | undefined,
}

const translate = i18n.translator(() => state.dict, i18n.resolveTemplate)

export function t(key: keyof Dictionary, params?: Record<string, string | number>) {
  const value: string | undefined = translate(key, params)
  return value ?? ""
}

export function initI18n(readStored: () => Promise<string | null> = async () => null): Promise<Locale> {
  const cached = state.init
  if (cached) return cached

  const promise = (async () => {
    const raw = await readStored().catch(() => null)
    const value = parseStored(raw)
    const next = pickLocale(value) ?? state.locale

    state.locale = next
    state.dict = await build(next)
    return next
  })().catch(() => state.locale)

  state.init = promise
  return promise
}
