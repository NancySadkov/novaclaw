import { createContext, useContext, type Accessor, type ParentProps } from "solid-js"
import { dict as en } from "../i18n/en"

export const HOST_I18N_KEYS = [
  "session.error.interrupted",
  "session.error.invalidRequest",
  "session.error.modelMissing",
  "session.error.noRoute",
  "session.error.authentication",
  "session.error.rateLimit",
  "session.error.quotaExceeded",
  "session.error.contentPolicy",
  "session.error.providerInternal",
  "session.error.upstreamUnavailable",
  "session.error.gatewayTimeout",
  "session.error.transport",
  "session.error.transportEndpoint",
  "session.error.offlineBlocked",
  "session.error.offlineBlockedEndpoint",
  "session.error.invalidProviderOutput",
  "session.error.unknownProvider",
  "session.error.toolFailure",
  "session.error.unknown",
] as const

export type HostI18nKey = (typeof HOST_I18N_KEYS)[number]

export type UiI18nKey = keyof typeof en | HostI18nKey

export type UiI18nParams = Record<string, string | number | boolean>

type BaseOf<K, Suffix extends string> = K extends `${infer B}.${Suffix}` ? B : never

export type UiPluralGroup = Extract<BaseOf<keyof typeof en, "one">, BaseOf<keyof typeof en, "other">>

export type UiI18n = {
  locale: Accessor<string>
  t: (key: UiI18nKey, params?: UiI18nParams) => string
  plural: (group: UiPluralGroup, count: number, params?: UiI18nParams) => string
}

function resolveTemplate(text: string, params?: UiI18nParams) {
  if (!params) return text
  return text.replace(/{{\s*([^}]+?)\s*}}/g, (_, rawKey) => {
    const key = String(rawKey)
    const value = params[key]
    return value === undefined ? "" : String(value)
  })
}

const englishRules = new Intl.PluralRules("en")

export const englishI18n: UiI18n = {
  locale: () => "en",
  t: (key, params) => {
    const value = key in en ? en[key as keyof typeof en] : undefined
    return value === undefined ? "" : resolveTemplate(value, params)
  },
  plural: (group, count, params) => {
    const category = englishRules.select(count)
    const key = `${group}.${category}` as keyof typeof en
    const value = key in en ? en[key] : en[`${group}.other`]
    return resolveTemplate(value, { ...params, count })
  },
}

const fallback = englishI18n

const Context = createContext<UiI18n>(fallback)

export function I18nProvider(props: ParentProps<{ value: UiI18n }>) {
  return <Context.Provider value={props.value}>{props.children}</Context.Provider>
}

export function useI18n() {
  return useContext(Context)
}
