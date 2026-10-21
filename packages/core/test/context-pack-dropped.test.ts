import { describe, expect, test } from "bun:test"
import { ProviderDispatch } from "@novaclaw/core/session/runner/provider-dispatch"
import { pack, packRequest } from "@novaclaw/core/session/runner/context-pack"
import { OldContext } from "@novaclaw/core/session/old-context"
import { LLM, Message, Model, SystemPart } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"

const routed = (limits: { context: number; output: number }) =>
  Model.make({ id: "dropped-test", provider: "test", route: OpenAIChat.route.with({ limits }) })

const model = routed({ context: 12_000, output: 4_096 })

const oversized = [
  Message.user(`old request ${"gamma ".repeat(6_000)}`),
  Message.assistant(`old answer ${"delta ".repeat(6_000)}`),
  Message.user("continue safely"),
]

const request = (messages: ReadonlyArray<Message>, system?: string) =>
  LLM.request({ model, messages: [...messages], tools: [], ...(system === undefined ? {} : { system }) })

const droppedFile = "/scratch/writer/tmp/oldctx-20260915T174500123Z.txt"
const notice = OldContext.tombstone(droppedFile)

describe("the packer says WHAT left, not only how much", () => {
  test("droppedMessages is the dropped set itself, and agrees with the count", () => {
    const result = pack(oversized, 12_000)
    expect(result.dropped).toBeGreaterThan(0)
    expect(result.droppedMessages.length).toBe(result.dropped)
    const keptObjects = new Set(result.messages)
    for (const message of result.droppedMessages) expect(keptObjects.has(message)).toBe(false)
    const droppedObjects = new Set(result.droppedMessages)
    for (const message of result.messages) expect(droppedObjects.has(message)).toBe(false)
    expect(result.droppedMessages.length + result.messages.length).toBe(oversized.length)
  })

  test("a demoted system message is NOT reported as dropped", () => {
    const messages = [Message.system("harness note"), Message.user("hello"), Message.assistant("hi")]
    const result = pack(messages, 200_000)
    expect(result.dropped).toBe(0)
    expect(result.droppedMessages).toEqual([])
  })
})

describe("the tombstone is reserved before the measurement and emitted only when true", () => {
  test("nothing dropped: the system prompt is byte-identical, notice or not", () => {
    const small = request([Message.user("hello"), Message.assistant("hi")], "you are a colleague")
    const plain = packRequest({ request: small, contextSize: 200_000 })
    const withNotice = packRequest({ request: small, contextSize: 200_000, droppedContextFile: droppedFile })
    expect(plain.dropped).toBe(0)
    expect(withNotice.dropped).toBe(0)
    expect(withNotice.system).toEqual(plain.system)
    expect(SystemPart.content(withNotice.system).some((part) => part.text.includes("holds earlier chat"))).toBe(false)
  })

  test("something dropped: the notice is a tail message and the system stays byte-identical", () => {
    const packed = packRequest({ request: request(oversized, "you are a colleague"), contextSize: 12_000 })
    const withNotice = packRequest({
      request: request(oversized, "you are a colleague"),
      contextSize: 12_000,
      droppedContextFile: droppedFile,
    })
    expect(withNotice.dropped).toBeGreaterThan(0)
    const parts = SystemPart.content(withNotice.system)
    expect(parts).toHaveLength(1)
    expect(parts[0]?.text).toBe("you are a colleague")
    expect(withNotice.system).toEqual(packed.system)
    expect(JSON.stringify(withNotice.messages.at(-1))).toContain(notice)
    expect(withNotice.messages.at(-1)?.role).toBe("user")
  })

  test("the notice's room is reserved BEFORE the packer measures", () => {
    const many = Array.from({ length: 40 }, (_, index) =>
      index % 2 === 0
        ? Message.user(`turn ${index} ${"x ".repeat(60)}`)
        : Message.assistant(`reply ${index} ${"y ".repeat(40)}`),
    )
    const bounded = LLM.request({ ...LLM.requestInput(request(many)), generation: { maxTokens: 8_192 } })
    let strict = 0
    for (let contextSize = 8_000; contextSize <= 30_000; contextSize += 100) {
      const without = packRequest({ request: bounded, contextSize })
      const withNotice = packRequest({ request: bounded, contextSize, droppedContextFile: droppedFile })
      expect(withNotice.dropped).toBeGreaterThanOrEqual(without.dropped)
      if (withNotice.dropped > without.dropped) strict++
    }
    expect(strict).toBeGreaterThan(0)
  })
})

describe("the request that leaves names the file the caller will write", () => {
  test("ProviderDispatch.prepare carries the notice at the conversation tail", () => {
    const prepared = ProviderDispatch.prepare({
      request: request(oversized, "you are a colleague"),
      promptCacheKey: "cache-key",
      contextSize: 12_000,
      hard: true,
      droppedContextFile: droppedFile,
    })
    expect(prepared.packed.dropped).toBeGreaterThan(0)
    expect(SystemPart.content(prepared.request.system).some((part) => part.text === notice)).toBe(false)
    expect(JSON.stringify(prepared.request.messages.at(-1))).toContain(notice)
    expect(prepared.packed.droppedMessages.length).toBe(prepared.packed.dropped)
  })

  test("no notice passed: the packed request is what it always was", () => {
    const prepared = ProviderDispatch.prepare({
      request: request(oversized, "you are a colleague"),
      promptCacheKey: "cache-key",
      contextSize: 12_000,
      hard: true,
    })
    const plain = packRequest({ request: request(oversized, "you are a colleague"), contextSize: 12_000, hard: true })
    expect(prepared.packed.dropped).toBe(plain.dropped)
    expect(prepared.packed.system).toEqual(plain.system)
  })
})
