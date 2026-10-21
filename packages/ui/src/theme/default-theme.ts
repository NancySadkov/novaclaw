
export const DEFAULT_THEME_ID = "nova"

export const LEGACY_THEME_IDS: readonly string[] = ["oc-1", "oc-2"]

const LEGACY = new Set(LEGACY_THEME_IDS)

export function normalizeThemeId(id: string | null | undefined): string | null | undefined {
  if (id === null || id === undefined) return id
  return LEGACY.has(id) ? DEFAULT_THEME_ID : id
}
