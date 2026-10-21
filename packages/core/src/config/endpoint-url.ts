export * as EndpointURL from "./endpoint-url"

import { Endpoint } from "@novaclaw/schema/endpoint"


const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

const OPAQUE_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:(?![/\d])/

const VERSION = /^v\d+[a-z0-9._-]*$/i

const OPERATIONS: readonly (readonly string[])[] = [
  ["chat", "completions"],
  ["images", "generations"],
  ["images", "edits"],
  ["audio", "transcriptions"],
  ["audio", "translations"],
  ["vectorize", "upsert"],
  ["vectorize", "query"],
  ["vectorize", "delete"],
  ["audio", "speech"],
  ["completions"],
  ["responses"],
  ["embeddings"],
  ["rerank"],
  ["moderations"],
  ["models"],
  ["vectorize"],
]

const isVersion = (segment: string): boolean => VERSION.test(segment)

const endsWith = (segments: readonly string[], suffix: readonly string[]): boolean =>
  segments.length >= suffix.length &&
  suffix.every((segment, index) => segments[segments.length - suffix.length + index] === segment)

const stripOperations = (segments: readonly string[]): readonly string[] => {
  let remaining = segments.slice()
  for (;;) {
    const operation = OPERATIONS.find((candidate) => endsWith(remaining, candidate))
    if (operation === undefined) return remaining
    remaining = remaining.slice(0, remaining.length - operation.length)
  }
}

const hostLooksLocal = (host: string): boolean => {
  const name = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
  if (name === "localhost" || name === "::1" || name === "0.0.0.0") return true
  if (/^127\./.test(name) || /^10\./.test(name) || /^192\.168\./.test(name) || /^169\.254\./.test(name)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(name)) return true
  if (/\.(local|internal|lan|home\.arpa)$/.test(name)) return true
  return !name.includes(".")
}

const defaultScheme = (withoutScheme: string): "http" | "https" => {
  try {
    return hostLooksLocal(new URL(`http://${withoutScheme}`).hostname) ? "http" : "https"
  } catch {
    return "https"
  }
}

const withScheme = (raw: string): string => {
  if (SCHEME.test(raw)) return raw
  if (raw.startsWith("//")) return `${defaultScheme(raw.slice(2))}:${raw}`
  return `${defaultScheme(raw)}://${raw}`
}

const build = (url: URL, segments: readonly string[]): string =>
  `${url.protocol}//${url.host}/${segments.join("/")}${segments.length > 0 ? "/" : ""}`

export interface Derived {
  readonly candidates: readonly string[]
  readonly canonical?: string
  readonly strippedBase?: string
}

export function derive(raw: string): Derived {
  const trimmed = raw.trim()
  if (trimmed === "") return { candidates: [] }
  if (!SCHEME.test(trimmed) && OPAQUE_SCHEME.test(trimmed)) return { candidates: [] }

  let url: URL
  try {
    url = new URL(withScheme(trimmed))
  } catch {
    return { candidates: [] }
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { candidates: [] }

  const original = url.pathname.split("/").filter((segment) => segment !== "")
  const stripped = stripOperations(original)
  const versioned = stripped.some(isVersion)
  const canonicalSegments = versioned ? stripped : [...stripped, "v1"]

  const canonical = build(url, canonicalSegments)
  const last = stripped[stripped.length - 1]
  const alternateSegments = last !== undefined && isVersion(last) ? stripped.slice(0, -1) : stripped
  const alternate = build(url, alternateSegments)

  return {
    candidates: alternate === canonical ? [canonical] : [canonical, alternate],
    canonical,
    strippedBase: build(url, stripped),
  }
}

export function candidates(raw: string): readonly string[] {
  return derive(raw).candidates
}

export const endpointKey = Endpoint.endpointKey

export function canonical(raw: string): string | undefined {
  return derive(raw).canonical
}

export function stripped(raw: string): string | undefined {
  return derive(raw).strippedBase
}

export function modelListCount(body: unknown): number {
  if (typeof body !== "object" || body === null) return -1
  const data = (body as { data?: unknown }).data
  if (!Array.isArray(data)) return -1
  return data.filter(
    (item) => typeof (item as { id?: unknown } | null)?.id === "string" && (item as { id: string }).id.length > 0,
  ).length
}
