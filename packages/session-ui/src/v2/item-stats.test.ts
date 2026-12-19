import { describe, expect, test } from "bun:test"
import type { SessionMessageAssistant } from "@novaclaw/sdk/v2"
import { combined, indexOf, keysOfParts, lastOfKind } from "./item-stats"

const index = indexOf([
  { messageID: "m1", channel: "reason", tokens: 10, surprisal: 10 * Math.log(2), perplexity: 2, genes: [["warmth", 4], ["_base", 3]] },
  { messageID: "m1", channel: "other", tokens: 10, surprisal: 10 * Math.log(8), perplexity: 8, genes: [["warmth", 1], ["wit", 2]] },
  { messageID: "m2", channel: "you", tokens: 5, surprisal: 0, perplexity: 1 },
])

describe("combined", () => {
  test("one item is shown as recorded", () => {
    expect(combined(index, [{ messageID: "m2", channel: "you" }])).toMatchObject({ tokens: 5, surprisal: 0, perplexity: 1 })
  })

  test("several items pool their tokens, so perplexity is the geometric mean over all of them", () => {
    const pooled = combined(index, [
      { messageID: "m1", channel: "reason" },
      { messageID: "m1", channel: "other" },
    ])
    expect(pooled?.tokens).toBe(20)
    expect(pooled?.perplexity).toBeCloseTo(4, 3)
    expect(pooled?.genes).toEqual([
      ["warmth", 5],
      ["_base", 3],
      ["wit", 2],
    ])
  })

  test("a key named twice is counted once", () => {
    const twice = combined(index, [
      { messageID: "m1", channel: "reason" },
      { messageID: "m1", channel: "reason" },
    ])
    expect(twice?.tokens).toBe(10)
  })

  test("nothing measured gives nothing to show", () => {
    expect(combined(index, [{ messageID: "m9", channel: "you" }])).toBeUndefined()
    expect(combined(index, [])).toBeUndefined()
  })

  test("genes stay absent when no pooled item reported them", () => {
    const local = indexOf([
      { messageID: "a", channel: "you", tokens: 2, surprisal: 0, perplexity: 1 },
      { messageID: "b", channel: "you", tokens: 2, surprisal: 0, perplexity: 1 },
    ])
    expect(combined(local, [{ messageID: "a", channel: "you" }, { messageID: "b", channel: "you" }])?.genes).toBeUndefined()
  })
})

type Part = SessionMessageAssistant["content"][number]
const reasoning = (id: string, text: string): Part => ({ type: "reasoning", id, text }) as Part
const text = (id: string, value: string): Part => ({ type: "text", id, text: value }) as Part
const tool = (id: string): Part => ({ type: "tool", id, name: "bash", time: { created: 0 }, state: { status: "pending", input: "" } }) as Part

describe("parts", () => {
  test("each part names the channel that wrote it; blank text names none", () => {
    expect(keysOfParts("m", [reasoning("r", "hm"), text("t", "  "), tool("c"), text("u", "done")])).toEqual([
      { messageID: "m", channel: "reason" },
      { messageID: "m", channel: "other" },
      { messageID: "m", channel: "you" },
    ])
  })

  test("only the last part of a kind carries the step's statistics, so they show once", () => {
    const first = reasoning("r1", "a")
    const second = reasoning("r2", "b")
    const blank = reasoning("r3", " ")
    const parts = [first, tool("c1"), second, blank]
    expect(lastOfKind(parts, first)).toBe(false)
    expect(lastOfKind(parts, second)).toBe(true)
  })
})
