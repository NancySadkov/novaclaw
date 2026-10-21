export * as WebSearchEngine from "./engine"

import { Effect, Schema } from "effect"

import { InstallationVersion } from "../installation/version"


export class SearchError extends Schema.TaggedErrorClass<SearchError>()("WebSearch.SearchError", {
  reason: Schema.String,
}) {}

export interface Result {
  readonly title: string
  readonly url: string
  readonly snippet?: string
  readonly engine: string
}

export type Gate = (url: string, request: Effect.Effect<string, SearchError>) => Effect.Effect<string, SearchError>

export interface SearchOptions {
  readonly limit: number
  readonly timeoutMs: number
  readonly gate: Gate
}

export interface Engine {
  readonly id: string
  readonly name: string
  readonly search: (query: string, options: SearchOptions) => Effect.Effect<readonly Result[], SearchError>
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export const USER_AGENT = `Mozilla/5.0 (compatible; NovaClaw/${InstallationVersion}; +https://novaclaw.app)`


const decodeEntities = (text: string): string =>
  text
    .replaceAll(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replaceAll(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")

export const stripHtml = (html: string): string =>
  decodeEntities(html.replaceAll(/<[^>]*>/g, ""))
    .replaceAll(/\s+/g, " ")
    .trim()

const CONTROL_OR_SPACE = new RegExp("[\\s\\u0000-\\u001f\\u007f]")

const safeUrl = (raw: string): string | undefined => {
  const url = raw.trim()
  if (!/^https?:/i.test(url)) return undefined
  return CONTROL_OR_SPACE.test(url) ? undefined : url
}

const entry = (fields: {
  readonly title: unknown
  readonly url: unknown
  readonly snippet?: unknown
  readonly engine: string
}): Result | undefined => {
  if (typeof fields.title !== "string" || typeof fields.url !== "string") return undefined
  const title = stripHtml(fields.title)
  const url = safeUrl(fields.url)
  if (title.length === 0 || url === undefined) return undefined
  const snippet = typeof fields.snippet === "string" ? stripHtml(fields.snippet) : ""
  return { title, url, engine: fields.engine, ...(snippet.length === 0 ? {} : { snippet }) }
}

export const unwrapRedirect = (href: string): string => {
  const trimmed = href.trim()
  const absolute = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed
  try {
    const url = new URL(absolute, "https://duckduckgo.com")
    const wrapped = url.searchParams.get("uddg")
    if (wrapped !== null && wrapped.length > 0) return wrapped
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : absolute
  } catch {
    return absolute
  }
}

export const parseDuckDuckGo = (html: string, limit: number): readonly Result[] => {
  const out: Result[] = []
  const anchor = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = anchor.exec(html)) !== null && out.length < limit) {
    const rest = html.slice(match.index, match.index + 4000)
    const snippetMatch = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(rest)
    const result = entry({
      title: match[2] ?? "",
      url: unwrapRedirect(match[1] ?? ""),
      snippet: snippetMatch === null ? undefined : (snippetMatch[1] ?? ""),
      engine: "duckduckgo",
    })
    if (result !== undefined) out.push(result)
  }
  return out
}

export const parseWikipedia = (body: unknown, limit: number): readonly Result[] => {
  const rows = (body as { query?: { search?: unknown } })?.query?.search
  if (!Array.isArray(rows)) return []
  const out: Result[] = []
  for (const row of rows) {
    if (out.length >= limit) break
    const record = row as Record<string, unknown>
    const title = record["title"]
    if (typeof title !== "string" || title.length === 0) continue
    const result = entry({
      title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(" ", "_"))}`,
      snippet: record["snippet"],
      engine: "wikipedia",
    })
    if (result !== undefined) out.push(result)
  }
  return out
}

export const parseSearxng = (body: unknown, limit: number): readonly Result[] => {
  const rows = (body as { results?: unknown })?.results
  if (!Array.isArray(rows)) return []
  const out: Result[] = []
  for (const row of rows) {
    if (out.length >= limit) break
    const record = row as Record<string, unknown>
    const result = entry({
      title: record["title"],
      url: record["url"],
      snippet: record["content"],
      engine: "searxng",
    })
    if (result !== undefined) out.push(result)
  }
  return out
}

export const canonicalUrl = (raw: string): string => {
  try {
    const url = new URL(raw)
    url.hash = ""
    for (const key of [...url.searchParams.keys()])
      if (key.startsWith("utm_") || key === "ref" || key === "fbclid") url.searchParams.delete(key)
    const path = url.pathname.replace(/\/+$/, "")
    return `${url.hostname.replace(/^www\./, "")}${path}${url.search}`.toLowerCase()
  } catch {
    return raw.trim().toLowerCase()
  }
}

export const mergeResults = (lists: readonly (readonly Result[])[], limit: number): readonly Result[] => {
  const scored = new Map<string, { result: Result; score: number; engines: Set<string> }>()
  for (const list of lists) {
    list.forEach((result, index) => {
      const key = canonicalUrl(result.url)
      const existing = scored.get(key)
      const contribution = 1 / (index + 2)
      if (existing === undefined) {
        scored.set(key, { result, score: contribution, engines: new Set([result.engine]) })
        return
      }
      existing.score += contribution
      existing.engines.add(result.engine)
      if ((existing.result.snippet?.length ?? 0) < (result.snippet?.length ?? 0))
        existing.result = { ...existing.result, snippet: result.snippet }
    })
  }
  return [...scored.values()]
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map(({ result, engines }) => ({ ...result, engine: [...engines].sort().join("+") }))
}


const fetchText = (fetchImpl: FetchLike, url: string, options: SearchOptions, init?: RequestInit) =>
  options.gate(
    url,
    Effect.tryPromise({
      try: async () => {
        const response = await fetchImpl(url, {
          ...init,
          signal: AbortSignal.timeout(options.timeoutMs),
          headers: { "User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9", ...(init?.headers ?? {}) },
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return await response.text()
      },
      catch: (error) => new SearchError({ reason: String(error) }),
    }),
  )

export const duckduckgo = (fetchImpl: FetchLike): Engine => ({
  id: "duckduckgo",
  name: "DuckDuckGo",
  search: (query, options) =>
    fetchText(fetchImpl, `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, options, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ q: query }).toString(),
    }).pipe(Effect.map((html) => parseDuckDuckGo(html, options.limit))),
})

export const wikipedia = (fetchImpl: FetchLike): Engine => ({
  id: "wikipedia",
  name: "Wikipedia",
  search: (query, options) =>
    fetchText(
      fetchImpl,
      `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=${options.limit}&srsearch=${encodeURIComponent(query)}`,
      options,
    ).pipe(
      Effect.flatMap((text) =>
        Effect.try({
          try: () => parseWikipedia(JSON.parse(text) as unknown, options.limit),
          catch: () => new SearchError({ reason: "Wikipedia returned something unreadable" }),
        }),
      ),
    ),
})

export const searxng = (fetchImpl: FetchLike, baseUrl: string): Engine => ({
  id: "searxng",
  name: `SearXNG (${baseUrl})`,
  search: (query, options) =>
    fetchText(
      fetchImpl,
      `${baseUrl.replace(/\/+$/, "")}/search?format=json&q=${encodeURIComponent(query)}`,
      options,
    ).pipe(
      Effect.flatMap((text) =>
        Effect.try({
          try: () => parseSearxng(JSON.parse(text) as unknown, options.limit),
          catch: () =>
            new SearchError({ reason: "That SearXNG instance did not return JSON — is its JSON format enabled?" }),
        }),
      ),
    ),
})
