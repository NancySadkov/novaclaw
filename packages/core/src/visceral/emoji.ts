export * as EmojiPalette from "./emoji"

import { GROUPS as DATA, VERSION as DATA_VERSION } from "./emoji-data.gen"

export const VERSION = DATA_VERSION

export interface Entry {
  readonly emoji: string
  readonly name: string
  readonly keywords: readonly string[]
}

export interface Group {
  readonly id: string
  readonly name: string
  readonly icon: string
  readonly entries: readonly Entry[]
  readonly emojis: readonly string[]
}

const ICONS: Record<string, string> = {
  smileys: "😀",
  people: "👋",
  nature: "🐻",
  food: "🍔",
  travel: "🚗",
  activities: "⚽",
  objects: "💡",
  symbols: "🔣",
  flags: "🏁",
}

const entryOf = (row: string): Entry => {
  const [emoji = "", name = "", words = ""] = row.split("\t")
  return { emoji, name, keywords: words === "" ? [] : words.split("|") }
}

export const GROUPS: readonly Group[] = DATA.map((group) => {
  const entries = group.rows.split("\n").map(entryOf)
  return {
    id: group.id,
    name: group.name,
    icon: ICONS[group.id] ?? entries[0]?.emoji ?? "",
    entries,
    emojis: entries.map((entry) => entry.emoji),
  }
})

export const ALL: readonly string[] = GROUPS.flatMap((group) => group.emojis)

const BY_EMOJI: ReadonlyMap<string, Entry> = new Map(
  GROUPS.flatMap((group) => group.entries.map((entry) => [entry.emoji, entry] as const)),
)

export const named = (emoji: string): Entry | undefined => BY_EMOJI.get(emoji)

export const FREQUENT: readonly string[] = ["👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "🎉", "😍", "🤔", "👏", "💯"]

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "")

const INDEX: readonly { readonly entry: Entry; readonly name: string; readonly nameWords: readonly string[]; readonly keywordWords: readonly string[] }[] =
  GROUPS.flatMap((group) =>
    group.entries.map((entry) => ({
      entry,
      name: entry.name,
      nameWords: wordsOf(entry.name),
      keywordWords: entry.keywords.flatMap(wordsOf),
    })),
  )

const scoreOf = (item: (typeof INDEX)[number], query: string, terms: readonly string[]): number => {
  let score = 0
  for (const term of terms) {
    if (item.nameWords.includes(term)) score += 4
    else if (item.keywordWords.includes(term)) score += 3
    else if (item.nameWords.some((word) => word.startsWith(term))) score += 2
    else if (item.keywordWords.some((word) => word.startsWith(term))) score += 1
    else return 0
  }
  if (item.name === query) score += 10
  else if (item.name.startsWith(query)) score += 2
  return score
}

export const search = (query: string, limit = 120): readonly Entry[] => {
  const normalized = query.trim().toLowerCase()
  const terms = wordsOf(normalized)
  if (terms.length === 0) return BY_EMOJI.has(normalized) ? [BY_EMOJI.get(normalized)!] : []
  return INDEX.map((item, order) => ({ item, order, score: scoreOf(item, normalized, terms) }))
    .filter((found) => found.score > 0)
    .sort((left, right) => right.score - left.score || left.order - right.order)
    .slice(0, limit)
    .map((found) => found.item.entry)
}
