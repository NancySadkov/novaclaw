export * as CommunityRoute from "./route"


export const dialable = (
  route: string,
  options?: {
    readonly hearsay?: boolean
  },
): string | undefined => {
  let url: URL
  try {
    url = new URL(route.trim())
  } catch {
    return undefined
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined
  if (url.username !== "" || url.password !== "") return undefined
  if (url.search !== "" || url.hash !== "") return undefined
  if (route.includes("#") || route.includes("?")) return undefined
  if (/(^|\/)\.\.(\/|$)/.test(route)) return undefined
  if (/%2e|%2f/i.test(route)) return undefined
  if (url.hostname === "") return undefined
  if (options?.hearsay === true && !reachableFromElsewhere(url.hostname)) return undefined
  const path = url.pathname.replace(/\/+$/, "")
  return `${url.origin}${path}`
}

export const isHearsay = (source: string): boolean => source !== "lan" && source !== "manual"

export const dialableAll = (routes: readonly string[], options?: { readonly hearsay?: boolean }): string[] => {
  const out: string[] = []
  for (const route of routes) {
    const clean = dialable(route, options)
    if (clean !== undefined && !out.includes(clean)) out.push(clean)
  }
  return out
}

const reachableFromElsewhere = (hostname: string): boolean => {
  const host = hostname.toLowerCase()
  if (host.startsWith("[")) {
    const inner = host.slice(1, -1)
    if (inner === "" || inner === "::1" || inner === "::" || inner.startsWith("fe80:")) return false
    if (inner.startsWith("::ffff:")) {
      const rest = inner.slice("::ffff:".length)
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest)
      if (hex === null) return reachableFromElsewhere(rest)
      const [hi, lo] = [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16)]
      return reachableFromElsewhere(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`)
    }
    return true
  }
  if (/^(\d+|0x[0-9a-f]+)$/.test(host)) return false
  const quad = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (quad === null) return host !== "localhost" && !host.endsWith(".localhost")
  const [a, b] = [Number(quad[1]), Number(quad[2])]
  if (a === 127 || a === 0) return false
  if (a === 169 && b === 254) return false
  if (a > 223) return false
  return true
}
