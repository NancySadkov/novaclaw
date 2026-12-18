export * as WebAddress from "./address"

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
const BARE_SCHEME = /^(https?):(?!\/\/)\/?/i
const OTHER_SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i
const LOCAL_HOST =
  /^(localhost|[^/:]+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[::1\])(?=[:/?#]|$)/i
const WRAPPING = /^[\s<"'`]+|[\s>"'`,;]+$/g

export const normalize = (raw: string): string => {
  const text = raw.replace(WRAPPING, "")
  if (HAS_SCHEME.test(text)) return text
  if (text.startsWith("//")) return `https:${text}`
  const bareScheme = BARE_SCHEME.exec(text)
  if (bareScheme) return `${bareScheme[1]!.toLowerCase()}://${text.slice(bareScheme[0].length)}`
  if (OTHER_SCHEME.test(text)) return text
  return `${LOCAL_HOST.test(text) ? "http" : "https"}://${text}`
}

export type Parsed =
  | { readonly ok: true; readonly url: URL; readonly href: string }
  | { readonly ok: false; readonly reason: string }

export const parse = (raw: string): Parsed => {
  const text = normalize(raw)
  if (text === "" || text === "https://") return { ok: false, reason: "no web address was given" }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { ok: false, reason: `"${raw.trim()}" is not a web address` }
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { ok: false, reason: `${url.protocol.slice(0, -1)} addresses are not web pages; only http and https can be fetched` }
  if (url.hostname === "") return { ok: false, reason: `"${raw.trim()}" names no site` }
  return { ok: true, url, href: url.href }
}
