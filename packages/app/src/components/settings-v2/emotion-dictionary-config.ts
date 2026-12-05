import { AffectDictionary } from "@novaclaw/core/affect/dictionary"

export const configOf = (raw: unknown): AffectDictionary.Config => {
  const item = (typeof raw === "object" && raw !== null ? raw : {}) as AffectDictionary.Config
  return { overrides: item.overrides ?? {}, custom: item.custom ?? [] }
}

export const withChange = (
  config: AffectDictionary.Config,
  entry: AffectDictionary.Entry,
  change: AffectDictionary.Settings,
): AffectDictionary.Config => {
  if (entry.builtin)
    return { ...config, overrides: { ...config.overrides, [entry.id]: { ...config.overrides?.[entry.id], ...change } } }
  return {
    ...config,
    custom: (config.custom ?? []).map((item) => (AffectDictionary.idOf(item.word) === entry.id ? { ...item, ...change } : item)),
  }
}

export const withReset = (config: AffectDictionary.Config, entry: AffectDictionary.Entry): AffectDictionary.Config =>
  entry.builtin
    ? { ...config, overrides: { ...config.overrides, [entry.id]: {} } }
    : { ...config, custom: (config.custom ?? []).filter((item) => AffectDictionary.idOf(item.word) !== entry.id) }

export const withAdded = (config: AffectDictionary.Config, word: string, icon: string): AffectDictionary.Config | undefined => {
  const id = AffectDictionary.idOf(word)
  if (id === "" || AffectDictionary.entries(config).some((entry) => entry.id === id)) return undefined
  return {
    ...config,
    custom: [
      ...(config.custom ?? []),
      { word: word.trim().slice(0, AffectDictionary.MAX_WORD), ...(icon.trim() === "" ? {} : { icon: icon.trim() }) },
    ],
  }
}
