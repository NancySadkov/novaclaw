import { describe, expect, test } from "bun:test"
import type { SessionMessage } from "@novaclaw/sdk/v2/client"
import { estimateSessionContextBreakdown } from "./session-context-breakdown"

const user = (id: string, text: string): SessionMessage =>
  ({
    id,
    type: "user",
    text,
    time: { created: 1 },
  }) as unknown as SessionMessage

const assistant = (id: string, text: string): SessionMessage =>
  ({
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "dgx-spark", modelID: "qwen3.6-35b" },
    content: [{ type: "text", id: `${id}-t`, text }],
    time: { created: 1 },
  }) as unknown as SessionMessage

describe("estimateSessionContextBreakdown", () => {
  test("estimates tokens and keeps remaining tokens as other", () => {
    const messages = [user("u1", "hello world"), assistant("a1", "assistant response")]

    const output = estimateSessionContextBreakdown({
      messages,
      input: 20,
      systemPrompt: "system prompt",
    })

    const map = Object.fromEntries(output.map((segment) => [segment.key, segment.tokens]))
    expect(map.system).toBe(3)
    expect(map.user).toBe(3)
    expect(map.assistant).toBe(5)
    expect(map.other).toBe(9)
    expect(map.system + map.user + map.assistant + map.other).toBe(20)
  })

  test("a file read held in the structured part counts toward tools", () => {
    const read = {
      id: "a2",
      type: "assistant",
      agent: "build",
      model: { providerID: "dgx-spark", modelID: "qwen3.6-35b" },
      content: [
        {
          type: "tool",
          id: "t1",
          name: "read",
          state: { status: "completed", input: {}, content: [], structured: { name: "big.md", content: "r".repeat(4_000) } },
        },
      ],
      time: { created: 1 },
    } as unknown as SessionMessage
    const output = estimateSessionContextBreakdown({ messages: [read], input: 5_000, systemPrompt: "" })
    const map = Object.fromEntries(output.map((segment) => [segment.key, segment.tokens]))
    expect(map.tool).toBeGreaterThan(900)
  })

  test("scales segments when estimates exceed input", () => {
    const messages = [user("u1", "x".repeat(400)), assistant("a1", "y".repeat(400))]

    const output = estimateSessionContextBreakdown({
      messages,
      input: 10,
      systemPrompt: "z".repeat(200),
    })

    const total = output.reduce((sum, segment) => sum + segment.tokens, 0)
    expect(total).toBeLessThanOrEqual(10)
    expect(output.every((segment) => segment.width <= 100)).toBeTrue()
  })

  test("a compaction hides the folded transcript instead of letting it dominate the composition", () => {
    const folded = [user("u1", "u".repeat(4_000)), assistant("a1", "a".repeat(4_000))]
    const rewrite = {
      id: "c1",
      type: "compaction",
      reason: "auto",
      summary: "",
      recent: "",
      metadata: { "compaction.after.tokens": 20 },
      time: { created: 1 },
    } as unknown as SessionMessage

    const output = estimateSessionContextBreakdown({
      messages: [...folded, rewrite, assistant("a2", "b".repeat(40))],
      input: 100,
    })

    const map = Object.fromEntries(output.map((segment) => [segment.key, segment.tokens]))
    expect(map.assistant).toBe(10)
    expect(map.user).toBeUndefined()
    expect(map.other).toBe(90)
  })
})
