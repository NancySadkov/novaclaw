export * as Endpoint from "./endpoint"

export const endpointKey = (url: string | undefined): string | undefined => {
  if (url === undefined) return undefined
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`
  } catch {
    return undefined
  }
}

export const providerIdForUrl = (url: string | undefined, fallback: string): string => {
  if (!url) return fallback
  try {
    return new URL(url).host || fallback
  } catch {
    return fallback
  }
}
