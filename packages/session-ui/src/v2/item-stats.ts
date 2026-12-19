import type {
  SessionMessageAssistantReasoning,
  SessionMessageAssistantText,
  SessionMessageAssistantTool,
} from "@novaclaw/sdk/v2"

export type StatsChannel = "reason" | "you" | "other"

export type GeneWeight = readonly [gene: string, weight: number]

export interface Measured {
  readonly tokens: number
  readonly surprisal: number
  readonly perplexity: number
  readonly genes?: readonly GeneWeight[]
}

export interface ItemStat extends Measured {
  readonly messageID: string
  readonly channel: StatsChannel
}

export interface StatsKey {
  readonly messageID: string
  readonly channel: StatsChannel
}

export type StatsIndex = ReadonlyMap<string, Measured>

const keyOf = (messageID: string, channel: StatsChannel): string => `${messageID}\u0000${channel}`

export const indexOf = (items: readonly ItemStat[]): StatsIndex =>
  new Map(items.map((item) => [keyOf(item.messageID, item.channel), item]))

const rounded = (value: number, places: number): number => {
  const scale = 10 ** places
  return Math.round(value * scale) / scale
}

export const combined = (index: StatsIndex, keys: readonly StatsKey[]): Measured | undefined => {
  const unique = [...new Set(keys.map((key) => keyOf(key.messageID, key.channel)))]
  const found = unique.flatMap((key) => {
    const value = index.get(key)
    return value === undefined ? [] : [value]
  })
  if (found.length === 0) return undefined
  if (found.length === 1) return found[0]
  const tokens = found.reduce((total, each) => total + each.tokens, 0)
  if (tokens === 0) return undefined
  const surprisal = found.reduce((total, each) => total + each.surprisal, 0)
  const reported = found.filter((each) => each.genes !== undefined)
  const sums = new Map<string, number>()
  for (const each of reported) for (const [gene, weight] of each.genes!) sums.set(gene, (sums.get(gene) ?? 0) + weight)
  const genes =
    reported.length === 0
      ? undefined
      : [...sums]
          .map(([gene, weight]) => [gene, rounded(weight, 4)] as const)
          .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
  return {
    tokens,
    surprisal: rounded(surprisal, 3),
    perplexity: rounded(Math.exp(surprisal / tokens), 3),
    ...(genes === undefined ? {} : { genes }),
  }
}

export type Part = SessionMessageAssistantText | SessionMessageAssistantReasoning | SessionMessageAssistantTool

const CHANNEL_OF: Readonly<Record<Part["type"], StatsChannel>> = { reasoning: "reason", text: "you", tool: "other" }

export const keysOfParts = (messageID: string, parts: readonly Part[]): StatsKey[] =>
  parts
    .filter((part) => part.type !== "text" || part.text.trim().length > 0)
    .map((part) => ({ messageID, channel: CHANNEL_OF[part.type] }))

export const lastOfKind = (parts: readonly Part[], part: Part): boolean => {
  const kind = part.type
  const last = parts.findLast((each) => each.type === kind && (each.type !== "reasoning" || each.text.trim().length > 0))
  return last === part
}

export const BASE_GENE = "_base"
