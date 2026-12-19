import { describe, expect, test } from "bun:test"
import { ItemStatistics } from "@novaclaw/core/item-statistics/item-statistics"
import type { TokenTrace } from "@novaclaw/core/token-trace/token-trace"

const entry = (id: number, messageID: string, channel: TokenTrace.Channel, logprob: number[], genes?: [string, number][][]): TokenTrace.Entry => ({
  id,
  messageID,
  channel,
  scores: { token: logprob.map((_, index) => `t${index}`), logprob, ...(genes === undefined ? {} : { genes }) } as TokenTrace.Scores,
})

describe("ItemStatistics.itemsOf", () => {
  test("joins every record of one step and channel, and leaves out what the colleague read", () => {
    const items = ItemStatistics.itemsOf([
      entry(1, "m1", "reason", [Math.log(0.5)], [[["warmth", 255]]]),
      entry(2, "m1", "read", [Math.log(0.1), Math.log(0.1)]),
      entry(3, "m1", "reason", [Math.log(0.5)], [[["warmth", 51], ["wit", 204]]]),
      entry(4, "m1", "you", [0, 0]),
    ])
    expect(items.map((item) => `${item.messageID}:${item.channel}`)).toEqual(["m1:reason", "m1:you"])
    const reason = items[0]!
    expect(reason.tokens).toBe(2)
    expect(reason.perplexity).toBeCloseTo(2, 3)
    expect(reason.genes).toEqual([
      ["warmth", 1.2],
      ["wit", 0.8],
    ])
    expect(items[1]!.perplexity).toBe(1)
    expect(items[1]!.genes).toBeUndefined()
  })

  test("is on when either Perplexity or Genome statistics is", () => {
    expect(ItemStatistics.on({ perplexity: true })).toBe(true)
    expect(ItemStatistics.on({ geneStatistics: true })).toBe(true)
    expect(ItemStatistics.on({})).toBe(false)
    expect(ItemStatistics.on(undefined)).toBe(false)
  })
})
