export const DEFAULT_CHARS = 2000
export const MONTH_CHARS = 20_000
export const CHARS_RANGE: readonly [number, number] = [64, 4096]
export const SEARCH_LIMIT = 10
export const MAX_PATTERN_CHARS = 200
export const FORMAT = "novaclaw.diary/1"
export const DAY_MS = 86_400_000

export interface Caps {
  readonly chars: number
}

export const DEFAULT_CAPS: Caps = { chars: DEFAULT_CHARS }

export const capsOf = (settings: { readonly diaryPageChars?: unknown }): Caps => {
  const asked = settings.diaryPageChars
  if (typeof asked !== "number" || !Number.isInteger(asked)) return DEFAULT_CAPS
  return { chars: Math.min(CHARS_RANGE[1], Math.max(CHARS_RANGE[0], asked)) }
}

const pad = (value: number) => String(value).padStart(2, "0")

export const dayAt = (at: number): string => {
  const date = new Date(at)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export const timeAt = (at: number): string => {
  const date = new Date(at)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export const zoneAt = (at: number): string => {
  const eastMinutes = -new Date(at).getTimezoneOffset()
  const sign = eastMinutes < 0 ? "-" : "+"
  const hours = Math.floor(Math.abs(eastMinutes) / 60)
  const minutes = Math.abs(eastMinutes) % 60
  return `UTC${sign}${hours}${minutes === 0 ? "" : `:${pad(minutes)}`}`
}

export const stampOf = (at: number): string => `${dayAt(at)} ${timeAt(at)}`

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

export const weekdayAt = (at: number): string => WEEKDAYS[new Date(at).getDay()]!

export const dateOf = (at: number): string => `${dayAt(at)}, ${weekdayAt(at)}`

export const startOf = (day: string): number => {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number]
  return new Date(year, month - 1, date).getTime()
}

export const dayOf = (written: string): string | undefined => {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(written.trim())
  if (match === null) return undefined
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const parsed = new Date(year, month - 1, date)
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === date
    ? dayAt(parsed.getTime())
    : undefined
}

export const yesterdayOf = (at: number): string => {
  const date = new Date(at)
  return dayAt(new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1, 12).getTime())
}

export const entryOf = (at: number, text: string): string =>
  `${timeAt(at)} - ${text.replace(/\s+/g, " ").trim().replace(/[\s.]+$/, "")}.`

const ENTRY = /(?:^|\s)\d{2}:\d{2}:\d{2} - /

export const linesIn = (page: string): readonly string[] =>
  page
    .split(/(?=(?:^|\s)\d{2}:\d{2}:\d{2} - )/)
    .map((entry) => entry.replace(ENTRY, "").trim())
    .filter((entry) => entry !== "")

const STAMPED = /(^|\s)(\d{2}:\d{2}:\d{2}) - ([\s\S]*?)(?=\s\d{2}:\d{2}:\d{2} - |$)/g

export const stampsIn = (page: string): readonly string[] => [...page.matchAll(STAMPED)].map((match) => match[2]!)

export const CORRECTION = "Correction:"
export const CORRECTION_CHARS = 300

export const correctionOf = (at: number, written: string): string =>
  `${stampOf(at)} ${CORRECTION} ${written.replace(/\s+/g, " ").trim().replace(/[\s.]+$/, "")}.`

export type Correction =
  | { readonly kind: "corrected"; readonly stamp: string; readonly entry: string; readonly text: string }
  | { readonly kind: "unfound"; readonly stamps: readonly string[] }
  | { readonly kind: "ambiguous"; readonly stamp: string }

export const corrected = (page: string, time: string, written: string, at: number): Correction => {
  const stamps = stampsIn(page)
  const asked = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time.trim())
  const hour = asked?.[1]?.padStart(2, "0")
  const chosen =
    asked === null
      ? []
      : stamps.filter((stamp) => (asked[3] === undefined ? stamp.slice(0, 5) === `${hour}:${asked[2]}` : stamp === `${hour}:${asked[2]}:${asked[3]}`))
  if (chosen.length === 0) return { kind: "unfound", stamps }
  if (chosen.length > 1) return { kind: "ambiguous", stamp: chosen[0]! }
  const stamp = chosen[0]!
  const entry = correctionOf(at, written)
  const text = page.replace(STAMPED, (whole, lead: string, found: string, body: string) =>
    found === stamp ? `${lead}${found} - ${body.trimEnd()} ${entry}` : whole,
  )
  return { kind: "corrected", stamp, entry, text }
}

const WORD = /[\p{L}\p{N}_-]+/gu
const FILLER = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "am", "has", "have", "had", "at", "to", "of", "in",
  "on", "for", "by", "with", "and", "or", "it", "its", "that", "this", "as", "from", "into", "so", "we", "our",
  "us", "i", "my", "me", "you", "your", "he", "she", "they", "their", "his", "her", "agreed", "said", "says",
  "now", "also", "just", "still",
])
const DENIAL = /\b(?:no|not|never|none|nothing|nobody|without|cannot)\b|n't\b/i
const SAME_FACT_SHARE = 0.75

const factOf = (text: string) => {
  const words = (text.toLowerCase().match(WORD) ?? []).filter((word) => !FILLER.has(word))
  return {
    content: new Set(words),
    numbers: [...new Set(words.filter((word) => /\d/.test(word)))].sort().join(" "),
    denied: DENIAL.test(text),
  }
}

export const sameFact = (first: string, second: string): boolean => {
  const [one, two] = [factOf(first), factOf(second)]
  if (one.numbers !== two.numbers || one.denied !== two.denied) return false
  const smaller = Math.min(one.content.size, two.content.size)
  if (smaller < 2) return false
  const shared = [...one.content].filter((word) => two.content.has(word)).length
  return shared / smaller >= SAME_FACT_SHARE
}

const SEARCH_WORD = /[\p{L}\p{N}][\p{L}\p{N}'-]*/gu

export const wordsOf = (written: string): readonly RegExp[] =>
  [...new Set((written.toLowerCase().match(SEARCH_WORD) ?? []).filter((word) => word.length > 2 && !FILLER.has(word)))].map(
    (word) => new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "iu"),
  )

export const searched = <P extends { readonly day: string; readonly text: string }>(
  pages: readonly P[],
  pattern: RegExp,
  words: readonly RegExp[],
  around: number,
  limit: number,
): P[] => {
  const distance = (page: P) => Math.abs(startOf(page.day) - around)
  const read = (page: P) => `${page.day} ${page.text}`
  const matched = pages.filter((page) => pattern.test(read(page)))
  if (matched.length > 0 || words.length < 2) return matched.sort((first, second) => distance(first) - distance(second)).slice(0, limit)
  const hits = (page: P) => words.filter((word) => word.test(read(page))).length
  return pages
    .map((page) => ({ page, hits: hits(page) }))
    .filter((scored) => scored.hits > 0)
    .sort((first, second) => second.hits - first.hits || distance(first.page) - distance(second.page))
    .slice(0, limit)
    .map((scored) => scored.page)
}

export const monthOf = (written: string): string | undefined => {
  const match = /^(\d{4})-(\d{1,2})$/.exec(written.trim())
  if (match === null) return undefined
  const month = Number(match[2])
  if (month < 1 || month > 12) return undefined
  return `${match[1]}-${pad(month)}`
}

export const monthRange = (month: string): { readonly from: string; readonly to: string } => ({
  from: `${month}-01`,
  to: `${month}-31`,
})

export const latestWithin = <P extends { readonly text: string }>(
  pages: readonly P[],
  chars: number = MONTH_CHARS,
): { readonly shown: readonly P[]; readonly left: readonly P[] } => {
  let used = 0
  let first = pages.length
  for (let index = pages.length - 1; index >= 0; index--) {
    const size = pages[index]!.text.length
    if (first < pages.length && used + size > chars) break
    used += size
    first = index
  }
  return { shown: pages.slice(first), left: pages.slice(0, first) }
}

const ENTRIES = /(?=(?:^|\s)\d{2}:\d{2}:\d{2} - )/

export const entriesIn = (page: string): readonly string[] =>
  page
    .split(ENTRIES)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")

export const latestEntries = <P extends { readonly text: string }>(page: P, chars: number): { readonly page: P; readonly left: number } => {
  if (page.text.length <= chars) return { page, left: 0 }
  const entries = entriesIn(page.text)
  let used = 0
  let first = entries.length
  for (let index = entries.length - 1; index >= 0; index--) {
    const size = entries[index]!.length + 1
    if (first < entries.length && used + size > chars) break
    used += size
    first = index
  }
  return { page: { ...page, text: entries.slice(first).join(" ") }, left: first }
}

export const focusedOn = <P extends { readonly day: string; readonly text: string }>(
  page: P,
  pattern: RegExp,
  words: readonly RegExp[],
  chars: number,
): P => {
  if (page.text.length <= chars) return page
  const entries = entriesIn(page.text)
  const matching = entries.filter((entry) => pattern.test(entry) || words.some((word) => word.test(entry)))
  const kept = matching.length === 0 ? page : { ...page, text: matching.join(" ") }
  return latestEntries(kept, chars).page
}

export const patternOf = (written: string): RegExp | string => {
  const source = written.trim()
  if (source === "") return "write what to look for"
  if (source.length > MAX_PATTERN_CHARS) return `keep the pattern under ${MAX_PATTERN_CHARS} characters`
  try {
    return new RegExp(source, "iu")
  } catch {
    return new RegExp(source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu")
  }
}
