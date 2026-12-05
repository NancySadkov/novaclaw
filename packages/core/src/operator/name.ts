export const FALLBACK_NAME = "User"

export const OWNER_ID = "owner"

export const asName = (raw: string | undefined): string | undefined => {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  return trimmed.charAt(0).toLocaleUpperCase() + trimmed.slice(1)
}

export interface Sources {
  readonly entered?: string
  readonly account?: string
}

export const chosen = (sources: Sources, system: () => string): string =>
  asName(sources.entered) ?? asName(sources.account) ?? system()

export const ownerName = (owner: { readonly name?: string } | undefined): string =>
  asName(owner?.name) ?? FALLBACK_NAME

export const nameIn = (
  roster: readonly { readonly id: string; readonly name?: string }[],
  fallback: () => string = () => FALLBACK_NAME,
): string => asName(roster.find((item) => item.id === OWNER_ID)?.name) ?? fallback()
