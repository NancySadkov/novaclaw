import * as i18n from "@solid-primitives/i18n"


export type Dict = object

const read = (dict: Dict, key: string): unknown => (dict as Record<string, unknown>)[key]

export function resolveTranslation(
  active: Dict,
  english: Dict,
  key: string,
  params?: Record<string, string | number | boolean>,
): string {
  const localized = read(active, key)
  const value = typeof localized === "string" ? localized : read(english, key)
  if (typeof value !== "string") return ""
  return params ? i18n.resolveTemplate(value, params) : value
}

export const PLURAL_CATEGORIES = ["zero", "one", "two", "few", "many", "other"] as const
export type PluralCategory = (typeof PLURAL_CATEGORIES)[number]

export const EXTRA_PLURAL_CATEGORIES = ["zero", "two", "few", "many"] as const

export function pluralGroups(dict: Dict): Set<string> {
  const out = new Set<string>()
  const record = dict as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!key.endsWith(".other")) continue
    const group = key.slice(0, -".other".length)
    if (`${group}.one` in record) out.add(group)
  }
  return out
}

const rules = new Map<string, Intl.PluralRules>()

export function pluralCategory(intl: string, count: number): PluralCategory {
  try {
    let rule = rules.get(intl)
    if (!rule) {
      rule = new Intl.PluralRules(intl)
      rules.set(intl, rule)
    }
    return rule.select(count) as PluralCategory
  } catch {
    return count === 1 ? "one" : "other"
  }
}

export function pluralKey(dict: Dict, intl: string, group: string, count: number): string {
  const key = `${group}.${pluralCategory(intl, count)}`
  return key in (dict as Record<string, unknown>) ? key : `${group}.other`
}
