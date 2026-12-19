export * as ItemStatistics from "./item-statistics"

import { TokenScores } from "@novaclaw/llm"
import { Perplexity } from "../perplexity/perplexity"
import { GeneStatistics } from "../gene-statistics/gene-statistics"
import { TokenTrace } from "../token-trace/token-trace"

export interface Measured {
  readonly tokens: number
  readonly surprisal: number
  readonly perplexity: number
  readonly genes?: GeneStatistics.Totals
}

export interface Item extends Measured {
  readonly messageID: string
  readonly channel: TokenTrace.Channel
}

export const of = (scores: TokenTrace.Scores | undefined): Measured | undefined => {
  const score = Perplexity.itemScore(scores)
  if (scores === undefined || score === undefined) return undefined
  const genes = GeneStatistics.totalsOf([scores])
  return { ...score, ...(genes === undefined ? {} : { genes }) }
}

export const itemsOf = (trace: readonly TokenTrace.Entry[]): readonly Item[] => {
  const joined = new Map<string, { messageID: string; channel: TokenTrace.Channel; scores: TokenTrace.Scores | undefined }>()
  for (const entry of trace) {
    if (!TokenTrace.WRITTEN.includes(entry.channel)) continue
    const key = `${entry.messageID}\u0000${entry.channel}`
    const held = joined.get(key)
    joined.set(key, {
      messageID: entry.messageID,
      channel: entry.channel,
      scores: TokenScores.joined(held?.scores, entry.scores),
    })
  }
  return [...joined.values()].flatMap(({ messageID, channel, scores }) => {
    const measured = of(scores)
    return measured === undefined ? [] : [{ messageID, channel, ...measured }]
  })
}

export const on = (officer: { readonly perplexity?: boolean | undefined; readonly geneStatistics?: boolean | undefined } | undefined): boolean =>
  officer?.perplexity === true || GeneStatistics.on(officer)
