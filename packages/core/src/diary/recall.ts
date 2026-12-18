import { Token } from "../util/token"

export const RECENT_TOKENS = 4096
export const RECENT_TOKENS_RANGE: readonly [number, number] = [128, 65_536]

export const recentTokensOf = (settings: { readonly recentDiaryTokens?: unknown }, context?: number): number => {
  const asked = settings.recentDiaryTokens
  const chosen =
    typeof asked !== "number" || !Number.isInteger(asked)
      ? RECENT_TOKENS
      : Math.min(RECENT_TOKENS_RANGE[1], Math.max(RECENT_TOKENS_RANGE[0], asked))
  if (context === undefined || !(context > 0)) return chosen
  return Math.max(RECENT_TOKENS_RANGE[0], Math.min(chosen, Math.floor(context / 4)))
}

export interface Shown {
  readonly day: string
  readonly text: string
}

export interface Entry {
  readonly day: string
  readonly stamp?: string
  readonly text: string
}

export type Source = "recalled"

export interface Held {
  readonly recalled: ReadonlySet<string>
}

export const NOTHING_HELD: Held = { recalled: new Set() }

const STAMPED = /(?:^|\s)(\d{2}:\d{2}:\d{2}) - /g

export const keyOf = (text: string): string =>
  text
    .replace(/`/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s.]+$/, "")
    .toLowerCase()

export const entriesOf = (page: Shown): readonly Entry[] => {
  const marks = [...page.text.matchAll(STAMPED)]
  if (marks.length === 0) {
    const text = page.text.trim()
    return text === "" ? [] : [{ day: page.day, text }]
  }
  const lead = page.text.slice(0, marks[0]!.index).trim()
  const stamped = marks.map((mark, index): Entry => {
    const start = mark.index! + mark[0].length
    const end = marks[index + 1]?.index ?? page.text.length
    return { day: page.day, stamp: mark[1]!, text: page.text.slice(start, end).trim() }
  })
  return lead === "" ? stamped : [{ day: page.day, text: lead }, ...stamped]
}

export const entryText = (entry: Entry): string => (entry.stamp === undefined ? entry.text : `${entry.stamp} - ${entry.text}`)

export const pagesOf = (entries: readonly Entry[]): readonly Shown[] => {
  const pages: { day: string; parts: string[] }[] = []
  for (const entry of entries) {
    const last = pages.at(-1)
    if (last !== undefined && last.day === entry.day) last.parts.push(entryText(entry))
    else pages.push({ day: entry.day, parts: [entryText(entry)] })
  }
  return pages.map((page) => ({ day: page.day, text: page.parts.join(" ") }))
}

export type Fresh =
  | { readonly kind: "fresh"; readonly pages: readonly Shown[] }
  | { readonly kind: "none" }
  | { readonly kind: "held"; readonly source: Source }

export const freshOf = (pages: readonly Shown[], held: Held): Fresh => {
  const entries = pages.flatMap(entriesOf)
  if (entries.length === 0) return { kind: "none" }
  const known = (entry: Entry) => held.recalled.has(keyOf(entry.text))
  const unseen = pages.flatMap((page) => {
    const own = entriesOf(page)
    const fresh = own.filter((entry) => entry.stamp !== undefined && !known(entry))
    const lead = own.filter((entry) => entry.stamp === undefined)
    if (fresh.length > 0) return [...lead, ...fresh]
    return lead.length === own.length ? lead.filter((entry) => !known(entry)) : []
  })
  if (unseen.length > 0) return { kind: "fresh", pages: pagesOf(unseen) }
  return { kind: "held", source: "recalled" }
}

export const latestOf = (pages: readonly Shown[], tokens: number): readonly Shown[] => {
  const entries = [...pages].sort((left, right) => left.day.localeCompare(right.day)).flatMap(entriesOf)
  let used = 0
  let first = entries.length
  for (let index = entries.length - 1; index >= 0; index--) {
    const cost = Token.estimate(`${entries[index]!.day} ${entryText(entries[index]!)}`)
    if (first < entries.length && used + cost > tokens) break
    used += cost
    first = index
  }
  return pagesOf(entries.slice(first))
}

export const heldFrom = (recalledPages: readonly Shown[]): Held => ({
  recalled: new Set(recalledPages.flatMap(entriesOf).map((entry) => keyOf(entry.text))),
})
