import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { LLM, Message, Model, SystemPart, ToolDefinition } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { SessionInput } from "../input"
import { PromptEstimate } from "./prompt-estimate"
import {
  budget,
  demoteSystemMessages,
  dropDanglingToolCalls,
  dropOrphanTools,
  estimateMessage,
  pack,
  packRequest,
  DEFAULT_CONTEXT_SIZE,
} from "./context-pack"

const user = (text: string) => Message.user(text)
const steer = (text: string) => Message.user(SessionInput.applySteerProvenance(text))
const assistantText = (text: string) => Message.assistant(text)
const assistantCall = (id: string, name = "read", input: unknown = { path: "a" }) =>
  Message.assistant([{ type: "tool-call", id, name, input }])
const toolResult = (id: string, name = "read", result: unknown = "ok") => Message.tool({ id, name, result })
const system = (text: string) => Message.system(text)
const reasoning = (text: string) => ({ type: "reasoning" as const, text })

describe("the pack never reduces the conversation", () => {
  const body = "z".repeat(2_000)
  const transcript = () => [
    user("task"),
    assistantCall("c1"),
    toolResult("c1", "read", body),
    assistantCall("c2"),
    toolResult("c2", "read", body),
    assistantText("done"),
  ]

  test("far over budget it keeps every message and every duplicate, and reports the overrun", () => {
    const messages = transcript()
    const packed = pack(messages, 100)
    expect(packed.messages).toEqual(messages)
    expect(packed.repaired).toBe(0)
    expect(packed.fits).toBe(false)
    expect(packed.findings).toContainEqual({
      kind: "budget-overrun",
      limitTokens: 100,
      afterTokens: packed.estimatedTokens,
      keptMessages: messages.length,
    })
  })

  test("packRequest leaves an over-budget history whole: the fold is compaction's job", () => {
    const messages = transcript()
    const request = LLM.request({
      model: Model.make({ id: "m", provider: "p", route: OpenAIChat.route }),
      messages,
    })
    const packed = packRequest({ request, contextSize: 1_024 })
    expect(packed.messages).toEqual(messages)
    expect(packed.repaired).toBe(0)
    expect(packed.fits).toBe(false)
  })

  test("a lone message larger than the whole window is still sent whole", () => {
    for (const last of [user("task ".repeat(5_000)), assistantText("work ".repeat(5_000))]) {
      const note = steer("Continue the task.")
      const result = pack([last, note], 512)
      expect(result.messages).toContainEqual(last)
      expect(result.fits).toBe(false)
    }
  })
})

const assistantThinkCall = (id: string, thought = "let me read it") =>
  Message.assistant([reasoning(thought), { type: "tool-call", id, name: "read", input: { path: "a" } }])

const unrenderableAssistant = (message: Message) =>
  message.role === "assistant" &&
  !message.content.some((part) => part.type === "text") &&
  !message.content.some((part) => part.type === "tool-call")

const noSystem: SystemPart[] = []
const noTools: ToolDefinition[] = []
const fakeModel = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })

const expectedBudget = (contextSize: number, reserve: number, margin = 0) => contextSize - reserve - 1 - margin

describe("budget", () => {
  test("subtracts system, tools, and the shared response reserve", () => {
    const value = budget({ contextSize: 64_000, system: noSystem, tools: noTools })
    expect(value).toBe(expectedBudget(64_000, PromptEstimate.MIN_RESPONSE_RESERVE))
  })

  test("reserve scales with the window for big contexts", () => {
    const value = budget({ contextSize: 256_000, system: noSystem, tools: noTools })
    expect(value).toBe(expectedBudget(256_000, PromptEstimate.MIN_RESPONSE_RESERVE))
  })

  test("an explicit maxTokens no longer narrows the prompt budget", () => {
    const value = budget({ contextSize: 64_000, system: noSystem, tools: noTools, maxTokens: 20_000 })
    expect(value).toBe(expectedBudget(64_000, PromptEstimate.MIN_RESPONSE_RESERVE))
  })

  test("an exact-route prefix-retention hint never narrows semantic history", () => {
    expect(
      budget({
        contextSize: 64_000,
        system: noSystem,
        tools: noTools,
        prefixCacheRetentionTokens: 12_000,
      }),
    ).toBe(expectedBudget(64_000, PromptEstimate.MIN_RESPONSE_RESERVE))
    expect(
      budget({
        contextSize: 64_000,
        system: noSystem,
        tools: noTools,
        prefixCacheRetentionTokens: 100_000,
      }),
    ).toBe(expectedBudget(64_000, PromptEstimate.MIN_RESPONSE_RESERVE))
  })

  test("keeps estimation margin separate from response reserve", () => {
    const value = budget({
      contextSize: 64_000,
      system: noSystem,
      tools: noTools,
      maxTokens: 20_000,
      promptMarginTokens: 3_000,
    })
    expect(value).toBe(expectedBudget(64_000, PromptEstimate.MIN_RESPONSE_RESERVE, 3_000))
  })

  test("a small window keeps a quarter for the answer", () => {
    expect(budget({ contextSize: 32_000, system: noSystem, tools: noTools, maxTokens: 32_000 })).toBe(
      expectedBudget(32_000, 2_048),
    )
    expect(budget({ contextSize: 4096, system: noSystem, tools: noTools, maxTokens: 64_000 })).toBe(
      expectedBudget(4096, 1024),
    )
  })

  test("system and tool text eat the budget, never below zero", () => {
    const bigSystem = [SystemPart.make("x".repeat(400_000))]
    expect(budget({ contextSize: 32_000, system: bigSystem, tools: noTools })).toBe(0)
  })

  test("one image divisor prices nested tool media while text-only system accounting is unchanged", () => {
    const image = {
      type: "media",
      mediaType: "image/png",
      data: readFileSync(
        path.join(import.meta.dir, "..", "..", "..", "..", "app", "public", "assets", "skin", "glyphs", "calendar.png"),
      ).toString("base64"),
    }
    const tools = [
      ToolDefinition.make({
        name: "vision",
        description: "inspect",
        inputSchema: { type: "object" },
        metadata: { example: image },
      }),
    ]
    const base = { contextSize: 64_000, system: [SystemPart.make("same text")], tools }
    expect(budget({ ...base, imagePatchPixels: 16 })).toBeLessThan(budget(base))
    expect(budget({ contextSize: 64_000, system: base.system, tools: noTools, imagePatchPixels: 16 })).toBe(
      budget({ contextSize: 64_000, system: base.system, tools: noTools }),
    )
  })
})

describe("estimateMessage", () => {
  test("scales with content length and adds tool-call overhead", () => {
    const small = estimateMessage(user("hi"))
    const large = estimateMessage(user("x".repeat(4000)))
    expect(large).toBeGreaterThan(small + 900)
    const call = estimateMessage(assistantCall("c1"))
    const noCall = estimateMessage(assistantText(JSON.stringify({ type: "tool-call", id: "c1" })))
    expect(call).toBeGreaterThanOrEqual(noCall)
  })
})

describe("dropDanglingToolCalls", () => {
  test("removes an unanswered tool call (the abort-mid-tool 400)", () => {
    const messages = [user("go"), assistantCall("c1"), assistantCall("c2"), toolResult("c2")]
    const repaired = dropDanglingToolCalls(messages)
    expect(repaired).toHaveLength(3)
    expect(repaired.some((m) => m.content.some((p) => p.type === "tool-call" && p.id === "c1"))).toBe(false)
  })

  test("keeps text siblings when only the call part is dangling", () => {
    const mixed = Message.assistant([
      Message.text("thinking"),
      { type: "tool-call", id: "c1", name: "read", input: {} },
    ])
    const repaired = dropDanglingToolCalls([mixed])
    expect(repaired).toHaveLength(1)
    expect(repaired[0]!.content).toHaveLength(1)
    expect(repaired[0]!.content[0]!.type).toBe("text")
  })

  test("answered calls untouched", () => {
    const messages = [assistantCall("c1"), toolResult("c1")]
    expect(dropDanglingToolCalls(messages)).toEqual(messages)
  })

  test("a reasoning-ONLY remainder is dropped, not sent as content:null", () => {
    const messages = [user("go"), assistantThinkCall("c1")]
    const repaired = dropDanglingToolCalls(messages)
    expect(repaired).toHaveLength(1)
    expect(repaired[0]!.role).toBe("user")
    expect(repaired.some(unrenderableAssistant)).toBe(false)
  })

  test("multiple reasoning parts around a dangling call still count as nothing renderable", () => {
    const message = Message.assistant([
      reasoning("first"),
      { type: "tool-call", id: "c1", name: "read", input: {} },
      reasoning("second"),
    ])
    expect(dropDanglingToolCalls([message])).toHaveLength(0)
  })

  test("reasoning + text SURVIVES — the text is still renderable", () => {
    const message = Message.assistant([
      reasoning("thinking"),
      Message.text("here is what I found"),
      { type: "tool-call", id: "c1", name: "read", input: {} },
    ])
    const repaired = dropDanglingToolCalls([message])
    expect(repaired).toHaveLength(1)
    expect(repaired[0]!.content.map((part) => part.type)).toEqual(["reasoning", "text"])
    expect(unrenderableAssistant(repaired[0]!)).toBe(false)
  })

  test("a thinking assistant whose call IS answered is untouched", () => {
    const messages = [user("go"), assistantThinkCall("c1"), toolResult("c1")]
    const repaired = dropDanglingToolCalls(messages)
    expect(repaired).toEqual(messages)
    expect(repaired[1]!.content.map((part) => part.type)).toEqual(["reasoning", "tool-call"])
  })

  test("wire legality: every call answered and every result owned, both paths", () => {
    const messages = [user("go"), assistantThinkCall("c1"), assistantThinkCall("c2"), toolResult("c2")]
    const repaired = dropOrphanTools(dropDanglingToolCalls(messages))
    const callIds = repaired.flatMap((m) => m.content.flatMap((p) => (p.type === "tool-call" ? [p.id] : [])))
    const resultIds = repaired.flatMap((m) => m.content.flatMap((p) => (p.type === "tool-result" ? [p.id] : [])))
    expect(callIds).toEqual(["c2"])
    expect(resultIds).toEqual(["c2"])
    expect(repaired.some(unrenderableAssistant)).toBe(false)
  })
})

describe("dropOrphanTools", () => {
  test("drops results whose owning assistant is gone, and empty-id results", () => {
    const kept = [toolResult("c9"), Message.tool({ id: "", name: "x", result: "r" }), user("go")]
    const repaired = dropOrphanTools(kept)
    expect(repaired).toHaveLength(1)
    expect(repaired[0]!.role).toBe("user")
  })

  test("keeps paired call+result", () => {
    const kept = [assistantCall("c1"), toolResult("c1")]
    expect(dropOrphanTools(kept)).toHaveLength(2)
  })
})

describe("demoteSystemMessages", () => {
  test("mid-history system becomes a provenance-prefixed user message", () => {
    const demoted = demoteSystemMessages([system("env changed")])
    expect(demoted[0]!.role).toBe("user")
    const text = demoted[0]!.content[0]!
    expect(text.type === "text" && text.text.startsWith(SessionInput.STEER_PROVENANCE_PREFIX)).toBe(true)
  })
})

describe("pack", () => {
  test("under budget: returns everything (repairs only)", () => {
    const messages = [user("task"), assistantText("done")]
    const result = pack(messages, 10_000)
    expect(result.messages).toHaveLength(2)
    expect(result.changed).toBe(false)
    expect(result.repaired).toBe(0)
    expect(result.fits).toBe(true)
  })

  test("zero-user transcript: never fabricates a task or renderable placeholder", () => {
    const only = Message.assistant([reasoning("private chain of thought")])
    const input = [only]
    const result = pack(input, 1)

    expect(result.messages).toEqual([only])
    expect(result.messages[0]).toBe(only)
    expect(result.messages.some((message) => message.role === "user")).toBe(false)
    expect(result.messages.some((message) => message.content.some((part) => part.type === "text"))).toBe(false)
  })

  test("the abort-mid-tool tail never packs a content:null assistant", () => {
    const messages = [user("original task"), assistantText("ok"), assistantThinkCall("c1")]
    const result = pack(messages, 10_000)
    expect(result.messages.some(unrenderableAssistant)).toBe(false)
    expect(result.changed).toBe(true)
    expect(result.repaired).toBe(1)
    expect(result.messages[0]).toEqual(messages[0])
  })

  test("over budget with a thinking tail: the repair still runs and nothing else is removed", () => {
    const filler = "q".repeat(8000)
    const messages = [user("original task"), assistantText(filler), assistantThinkCall("c1")]
    const result = pack(messages, 100)
    expect(result.messages.some(unrenderableAssistant)).toBe(false)
    expect(result.messages).toEqual(messages.slice(0, 2))
    expect(result.fits).toBe(false)
  })
})

describe("packRequest typed system shares", () => {
  test("applies an anchored correction once at the overall history boundary", () => {
    const request = LLM.request({
      model: fakeModel,
      generation: { maxTokens: 8192 },
      messages: [
        assistantText("a".repeat(20_000)),
        assistantText("b".repeat(20_000)),
        user("c".repeat(20_000)),
      ],
    })
    const limit = (packed: ReturnType<typeof packRequest>) =>
      packed.findings.find((finding) => finding.kind === "budget-overrun")?.limitTokens
    const ordinary = packRequest({ request, contextSize: 12_000 })
    const undercount = packRequest({ request, contextSize: 12_000, promptCorrectionTokens: 1_500 })
    const larger = packRequest({ request, contextSize: 12_000, promptCorrectionTokens: 1_000 })
    expect(limit(ordinary)! - limit(undercount)!).toBe(1_500)
    expect(limit(ordinary)! - limit(larger)!).toBe(1_000)
    expect(ordinary.messages).toEqual([...request.messages])
    expect(undercount.messages).toEqual([...request.messages])
  })


})

describe("defaults", () => {
  test("the no-window fallback is conservative, not the model max", () => {
    expect(DEFAULT_CONTEXT_SIZE).toBe(32_000)
  })
})

describe("image history is not priced for space it never used", () => {
  const IMAGE_B64 = readFileSync(
    path.join(import.meta.dir, "..", "..", "..", "..", "app", "public", "assets", "skin", "glyphs", "calendar.png"),
  ).toString("base64")
  const imageResult = (id: string) =>
    Message.tool({
      id,
      name: "read",
      result: [
        { type: "text", text: "Image read successfully" },
        { type: "file", uri: `data:image/png;base64,${IMAGE_B64}`, mime: "image/png", name: `${id}.png` },
      ],
    })

  const sixImages = () => {
    const messages = [user("describe every icon")]
    for (let index = 0; index < 6; index++) {
      messages.push(assistantCall(`c${index}`, "read", { path: `icon-${index}.png` }))
      messages.push(imageResult(`c${index}`))
    }
    return messages
  }

  test("six real images fit a 20,000-token budget — the old estimate called them over 40,000", () => {
    const result = pack(sixImages(), 20_000)
    expect(result.fits, "this is ~400 provider tokens").toBe(true)
    expect(result.changed).toBe(false)
  })

  test("but six equally-large TEXT results still overflow the same budget", () => {
    const messages = [user("read every file")]
    for (let index = 0; index < 6; index++) {
      messages.push(assistantCall(`t${index}`))
      messages.push(toolResult(`t${index}`, "read", "o".repeat(47_000)))
    }
    const result = pack(messages, 20_000)
    expect(result.fits, "70,000 tokens of real text cannot fit").toBe(false)
  })

  test("a smaller route patch changes media estimates and the fit, while text-only packing is identical", () => {
    const images = sixImages()
    const ordinaryTokens = images.reduce((sum, message) => sum + estimateMessage(message), 0)
    const denseTokens = images.reduce((sum, message) => sum + estimateMessage(message, 16), 0)
    const boundary = Math.floor((ordinaryTokens + denseTokens) / 2)

    expect(denseTokens).toBeGreaterThan(ordinaryTokens)
    expect(pack(images, boundary).fits).toBe(true)
    expect(pack(images, boundary, { imagePatchPixels: 16 }).fits).toBe(false)

    const text = [user("task"), assistantText("x".repeat(4_000)), assistantText("done")]
    expect(pack(text, 1_000, { imagePatchPixels: 16 })).toEqual(pack(text, 1_000))
  })

  test("packRequest applies the same image divisor used by direct message estimates", () => {
    const request = LLM.request({ model: fakeModel, generation: { maxTokens: 8192 }, messages: sixImages() })
    const ordinary = packRequest({ request, contextSize: 10_000 })
    const dense = packRequest({ request, contextSize: 10_000, imagePatchPixels: 16 })
    expect(dense.estimatedTokens).toBeGreaterThan(ordinary.estimatedTokens)
    expect(ordinary.estimatedTokens).toBe(ordinary.messages.reduce((sum, message) => sum + estimateMessage(message), 0))
    expect(dense.estimatedTokens).toBe(dense.messages.reduce((sum, message) => sum + estimateMessage(message, 16), 0))
  })
})
