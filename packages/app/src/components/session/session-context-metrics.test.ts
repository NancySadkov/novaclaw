import { describe, expect, test } from "bun:test"
import type { SessionMessage } from "@novaclaw/sdk/v2/client"
import { Token } from "@novaclaw/core/util/token"
import { getSessionContext, getSessionTokenTotal, liveContextMessages } from "./session-context-metrics"

const assistant = (
  id: string,
  tokens: { input: number; output: number; reasoning: number; read: number; write: number },
  providerID = "openai",
  modelID = "gpt-4.1",
) => {
  return {
    id,
    type: "assistant",
    model: { providerID, id: modelID, variant: "default" },
    content: [],
    tokens: {
      input: tokens.input,
      output: tokens.output,
      reasoning: tokens.reasoning,
      cache: {
        read: tokens.read,
        write: tokens.write,
      },
    },
    time: { created: 1, completed: 2 },
  } as unknown as SessionMessage
}

const withContext = (message: SessionMessage, context: unknown) => ({ ...message, context }) as SessionMessage

const user = (id: string) => {
  return {
    id,
    type: "user",
    text: "",
    time: { created: 1 },
  } as unknown as SessionMessage
}

const compaction = (id: string, metadata: Record<string, unknown>) => {
  return {
    id,
    type: "compaction",
    reason: "auto",
    summary: "",
    recent: "",
    metadata,
    time: { created: 1 },
  } as unknown as SessionMessage
}

describe("getSessionContext", () => {
  const model = (providerID: string, modelID: string) =>
    providerID === "openai" && modelID === "gpt-4.1" ? { name: "GPT-4.1", limit: { context: 1000 } } : undefined

  test("computes usage from latest assistant with tokens", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 0, output: 0, reasoning: 0, read: 0, write: 0 }),
      assistant("a2", { input: 300, output: 100, reasoning: 50, read: 25, write: 25 }),
    ]
    const providers = [{ id: "openai", name: "OpenAI" }]

    const ctx = getSessionContext(messages, providers, model)

    expect(ctx?.message.id).toBe("a2")
    expect(ctx?.usage).toBe(50)
    expect(ctx?.modelLabel).toBe("GPT-4.1")
  })

  test("uses one provider request for context pressure, not aggregated reasoning phases", () => {
    const message = withContext(assistant("a1", { input: 352_505, output: 515, reasoning: 80, read: 0, write: 0 }), {
      window: 262_144,
      estimatedTokens: 137_539,
      findings: [],
      promptAnchor: { reportedTokens: 117_451 },
    })

    const ctx = getSessionContext([message], [], model)

    expect(ctx?.input).toBe(117_451)
    expect(ctx?.total).toBe(118_046)
    expect(ctx?.limit).toBe(262_144)
    expect(ctx?.usage).toBe(45)
  })

  test("🔴 a step still generating counts its packed prompt plus everything it has streamed so far", () => {
    const open = {
      ...withContext(assistant("a1", { input: 0, output: 0, reasoning: 0, read: 0, write: 0 }), {
        window: 32_000,
        estimatedTokens: 1_000,
        findings: [],
      }),
      time: { created: 1 },
      content: [
        { type: "reasoning", id: "r", text: "x".repeat(20_000) },
        { type: "text", id: "t", text: "y".repeat(400) },
        { type: "tool", id: "c", name: "bash", state: { status: "pending", input: "z".repeat(400) } },
      ],
    } as unknown as SessionMessage

    const ctx = getSessionContext([open], [], model)

    expect(ctx?.total).toBe(1_000 + Token.estimateFromChars(20_800))
    expect(ctx?.total).toBeGreaterThan(1_000)
    expect(ctx?.limit).toBe(32_000)
  })

  test("falls back to the packed request estimate when provider usage is absent", () => {
    const message = withContext(assistant("a1", { input: 300_000, output: 40, reasoning: 10, read: 0, write: 0 }), {
      window: 200_000,
      estimatedTokens: 80_000,
      findings: [],
    })

    const ctx = getSessionContext([message], [], model)

    expect(ctx?.input).toBe(80_000)
    expect(ctx?.total).toBe(80_050)
    expect(ctx?.limit).toBe(200_000)
    expect(ctx?.usage).toBe(40)
  })

  test("keeps the newest context receipt even when its provider usage is wholly absent", () => {
    const older = assistant("older", { input: 25_000, output: 10, reasoning: 0, read: 0, write: 0 })
    const newest = withContext(assistant("newest", { input: 0, output: 0, reasoning: 0, read: 0, write: 0 }), {
      window: 100_000,
      estimatedTokens: 60_000,
      findings: [],
    })

    const ctx = getSessionContext([older, newest], [], model)

    expect(ctx?.message.id).toBe("newest")
    expect(ctx?.total).toBe(60_000)
  })

  test("preserves the fallback model label and null usage when model metadata is missing", () => {
    const messages = [assistant("a1", { input: 40, output: 10, reasoning: 0, read: 0, write: 0 }, "p-1", "m-1")]
    const providers = [{ id: "p-1" }]

    const ctx = getSessionContext(messages, providers, model)

    expect(ctx?.modelLabel).toBe("m-1")
    expect(ctx?.limit).toBeUndefined()
    expect(ctx?.usage).toBeNull()
  })

  test("recomputes when message array is mutated in place", () => {
    const messages = [assistant("a1", { input: 10, output: 10, reasoning: 10, read: 10, write: 10 })]
    const providers = [{ id: "openai" }]

    const one = getSessionContext(messages, providers, model)
    messages.push(assistant("a2", { input: 100, output: 20, reasoning: 0, read: 0, write: 0 }))
    const two = getSessionContext(messages, providers, model)

    expect(one?.message.id).toBe("a1")
    expect(two?.message.id).toBe("a2")
  })

  test("returns undefined when inputs are undefined", () => {
    const ctx = getSessionContext(undefined, undefined)

    expect(ctx).toBeUndefined()
  })

  test("computes stored session token totals", () => {
    expect(
      getSessionTokenTotal({
        input: 10,
        output: 20,
        reasoning: 30,
        cache: { read: 40, write: 50 },
      }),
    ).toBe(150)
  })

  test("a compaction supersedes an older receipt instead of leaving the pre-rewrite figure standing", () => {
    const pre = withContext(assistant("a1", { input: 215_485, output: 518, reasoning: 0, read: 0, write: 0 }), {
      window: 262_144,
      estimatedTokens: 215_428,
      findings: [],
    })
    const rewrite = compaction("c1", { "compaction.after.tokens": 53_151, "compaction.window": 262_144 })

    const stale = getSessionContext([pre], [], model)
    const fresh = getSessionContext([pre, rewrite], [], model)

    expect(stale?.usage).toBe(82)
    expect(fresh?.input).toBe(53_151)
    expect(fresh?.total).toBe(53_151)
    expect(fresh?.usage).toBe(20)
  })

  test("the next assistant receipt takes over from the compaction once the turn lands", () => {
    const rewrite = compaction("c1", { "compaction.after.tokens": 53_151, "compaction.window": 262_144 })
    const next = withContext(assistant("a2", { input: 74_633, output: 413, reasoning: 0, read: 0, write: 0 }), {
      window: 262_144,
      estimatedTokens: 59_789,
      findings: [],
    })

    const ctx = getSessionContext([rewrite, next], [], model)

    expect(ctx?.total).toBe(60_202)
    expect(ctx?.usage).toBe(23)
  })

  test("keeps the receipt when a compaction carries no after-token metadata", () => {
    const pre = withContext(assistant("a1", { input: 300_000, output: 40, reasoning: 10, read: 0, write: 0 }), {
      window: 200_000,
      estimatedTokens: 80_000,
      findings: [],
    })

    const ctx = getSessionContext([pre, compaction("c1", {})], [], model)

    expect(ctx?.total).toBe(80_050)
    expect(ctx?.usage).toBe(40)
  })

  test("the live context starts at the newest compaction that actually rewrote it", () => {
    const folded = [assistant("a1", { input: 10, output: 10, reasoning: 0, read: 0, write: 0 }), user("u1")]
    const rewrite = compaction("c1", { "compaction.after.tokens": 53_151 })
    const tail = assistant("a2", { input: 10, output: 10, reasoning: 0, read: 0, write: 0 })

    expect(liveContextMessages([...folded, rewrite, tail]).map((message) => message.id)).toEqual(["c1", "a2"])
    expect(liveContextMessages([...folded, compaction("c2", {})])).toHaveLength(3)
    expect(liveContextMessages(folded)).toHaveLength(2)
  })
})
