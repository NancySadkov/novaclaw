import { describe, expect, test } from "bun:test"
import { LLMEvent, TokenScores, Usage } from "@novaclaw/llm"
import { Perplexity } from "@novaclaw/core/perplexity/perplexity"
import { GeneStatistics } from "@novaclaw/core/gene-statistics/gene-statistics"
import { TokenTrace } from "@novaclaw/core/token-trace/token-trace"

const flat = (count: number, logprob: number) => ({ logprob: Array.from({ length: count }, () => logprob) })

describe("Perplexity", () => {
  test("is off unless switched on, and the threshold is kept inside sane bounds", () => {
    expect(Perplexity.settingsOf(undefined)).toEqual({ measured: false, threshold: Perplexity.DEFAULT_THRESHOLD, selfAssess: false })
    expect(Perplexity.settingsOf({ perplexity: true, perplexityThreshold: 0.2, perplexitySelfAssess: true })).toEqual({
      measured: true,
      threshold: Perplexity.MIN_THRESHOLD,
      selfAssess: true,
    })
    expect(Perplexity.thresholdOf(Number.NaN)).toBe(Perplexity.DEFAULT_THRESHOLD)
    expect(Perplexity.on(Perplexity.settingsOf({ perplexitySelfAssess: true }))).toBe(true)
  })

  test("a sample's perplexity is e to the mean surprisal of its tokens", () => {
    const sample = Perplexity.sampleOf([flat(10, -Math.log(4)), flat(10, -Math.log(4))])
    expect(sample.tokens).toBe(20)
    expect(Perplexity.perplexityOf(sample)).toBeCloseTo(4, 6)
    expect(Perplexity.perplexityOf(Perplexity.EMPTY)).toBeUndefined()
  })

  test("the threshold grades a sample: under it confident, at it moderate, three times it high", () => {
    const settings = Perplexity.settingsOf({ perplexity: true, perplexityThreshold: 3 })
    const graded = (perplexity: number) => Perplexity.measuredGrade(Perplexity.sampleOf([flat(20, -Math.log(perplexity))]), settings)
    expect(graded(1.5)).toBe("confident")
    expect(graded(3.01)).toBe("moderate")
    expect(graded(9.5)).toBe("high")
  })

  test("too few tokens are not a sample", () => {
    const settings = Perplexity.settingsOf({ perplexity: true })
    expect(Perplexity.measuredGrade(Perplexity.sampleOf([flat(Perplexity.MIN_SAMPLE_TOKENS - 1, -9)]), settings)).toBeUndefined()
  })

  test("only moderate and high are felt, in the colleague's own voice", () => {
    expect(Perplexity.sensation("confident")).toBeUndefined()
    expect(Perplexity.sensation(undefined)).toBeUndefined()
    expect(Perplexity.sensation("moderate")).toEqual({ source: "perplexity", text: "I feel moderately perplexed." })
    expect(Perplexity.sensation("high")).toEqual({ source: "perplexity", text: "This feels highly perplexing." })
  })

  test("a self-assessment is read from one word, and the stronger of two grades wins", () => {
    expect(Perplexity.selfAssessedGrade("Confident.")).toBe("confident")
    expect(Perplexity.selfAssessedGrade("I'd say moderately")).toBe("moderate")
    expect(Perplexity.selfAssessedGrade("HIGHLY")).toBe("high")
    expect(Perplexity.selfAssessedGrade("")).toBeUndefined()
    expect(Perplexity.stronger("moderate", "high")).toBe("high")
    expect(Perplexity.stronger("moderate", undefined)).toBe("moderate")
    expect(Perplexity.stronger(undefined, undefined)).toBeUndefined()
  })

  test("an item's score is its token count, its cumulative surprisal and its perplexity", () => {
    expect(Perplexity.itemScore({ logprob: [-1, -2, -3] })).toEqual({ tokens: 3, surprisal: 6, perplexity: 7.389 })
    expect(Perplexity.itemScore(undefined)).toBeUndefined()
    expect(Perplexity.itemScore({ logprob: [] })).toBeUndefined()
  })
})

describe("GeneStatistics", () => {
  test("a gene's total over a span is the sum of its fp8 shares, strongest first", () => {
    const totals = GeneStatistics.totalsOf([
      { token: ["a", "b"], genes: [[["identity", 255], ["shell", 51]], [["identity", 102]]] },
      { token: ["c"], genes: [[["shell", 255]]] },
    ])
    expect(totals).toEqual([
      ["identity", 1.4],
      ["shell", 1.2],
    ])
  })

  test("tokens without gene pairs are no statistics at all, which is not the same as no gene", () => {
    expect(GeneStatistics.totalsOf([{ token: ["a"] }])).toBeUndefined()
    expect(GeneStatistics.totalsOf([{ token: ["a"], genes: [[]] }])).toEqual([])
    expect(GeneStatistics.reported([{}])).toBe(false)
    expect(GeneStatistics.reported([{ genes: [[]] }])).toBe(true)
  })

  test("it is off unless switched on", () => {
    expect(GeneStatistics.on(undefined)).toBe(false)
    expect(GeneStatistics.on({ geneStatistics: true })).toBe(true)
  })
})

describe("TokenTrace.collector", () => {
  test("it keeps thinking, answer and other tokens apart and empties when drained", () => {
    const collector = TokenTrace.collector()
    const scored = (token: string, logprob: number) => TokenScores.metadata({ token: [token], logprob: [logprob] })
    collector.observe(LLMEvent.reasoningDelta({ id: "reasoning-0", text: "Hm", providerMetadata: scored("Hm", -1) }))
    collector.observe(LLMEvent.reasoningDelta({ id: "reasoning-0", text: "m", providerMetadata: scored("m", -2) }))
    collector.observe(LLMEvent.textDelta({ id: "text-0", text: "Yes", providerMetadata: scored("Yes", -0.5) }))
    collector.observe(LLMEvent.textDelta({ id: "text-0", text: " unscored" }))
    collector.observe(LLMEvent.stepFinish({ index: 0, reason: "stop", providerMetadata: scored("</think>", -0.1) }))
    expect(collector.generatedTokens()).toBe(4)
    expect(collector.drain()).toEqual([
      { channel: "reason", scores: { token: ["Hm", "m"], logprob: [-1, -2] } },
      { channel: "you", scores: { token: ["Yes"], logprob: [-0.5] } },
      { channel: "other", scores: { token: ["</think>"], logprob: [-0.1] } },
    ])
    expect(collector.drain()).toEqual([])
    expect(collector.generatedTokens()).toBe(4)
  })

  test("tokens the model read are kept on their own channel and never count as generated", () => {
    const collector = TokenTrace.collector()
    collector.observe(
      LLMEvent.stepFinish({
        index: 0,
        reason: "stop",
        providerMetadata: { openai: { [TokenScores.CONTEXT_KEY]: { token: ["Hel", "lo"], logprob: [-3.5, -0.25] } } },
      }),
    )
    expect(collector.generatedTokens()).toBe(0)
    expect(collector.drain()).toEqual([{ channel: "read", scores: { token: ["Hel", "lo"], logprob: [-3.5, -0.25] } }])
  })

  test("a token the server scores again on a later request is kept once, by its place in the prompt", () => {
    const read = (tokens: string[], promptTokens: number, through: number) => {
      const collector = TokenTrace.collector(through)
      collector.observe(
        LLMEvent.stepFinish({
          index: 0,
          reason: "stop",
          usage: new Usage({ inputTokens: promptTokens, outputTokens: 1 }),
          providerMetadata: { openai: { [TokenScores.CONTEXT_KEY]: { token: tokens, logprob: tokens.map(() => -1) } } },
        }),
      )
      return { kept: collector.drain().flatMap((each) => each.scores.token), through: collector.readThrough() }
    }
    expect(read(["a", "b", "c"], 10, 0)).toEqual({ kept: ["a", "b", "c"], through: 10 })
    expect(read(["b", "c", "d", "e"], 12, 10)).toEqual({ kept: ["d", "e"], through: 12 })
    expect(read(["d", "e"], 12, 12)).toEqual({ kept: [], through: 12 })
    expect(read(["x", "y"], 14, 10)).toEqual({ kept: ["x", "y"], through: 14 })
    expect(read(["s", "u", "m"], 5, 12)).toEqual({ kept: ["s", "u", "m"], through: 5 })
    expect(TokenTrace.unread({ token: ["a"], logprob: [-1] }, undefined, 7)).toEqual({ scores: { token: ["a"], logprob: [-1] }, readThrough: 7 })
  })
})
