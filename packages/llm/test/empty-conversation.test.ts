import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { LLM } from "../src"
import * as Protocols from "../src/protocols"
import { Auth, LLMClient } from "../src/route"
import type { Protocol } from "../src/route/protocol"
import { LLMError, type LLMRequest } from "../src/schema"

const raw = (patch: Record<string, unknown>): LLMRequest =>
  ({
    model: { id: "test-model", route: { defaults: {} } },
    system: [],
    messages: [],
    tools: [],
    ...patch,
  }) as unknown as LLMRequest

const USER_TURN = { role: "user", content: [{ type: "text", text: "Say hello." }] }
const MISSING_USER_QUERY =
  "[Automated NovaClaw check — not a message from your user.] Handle the pending NovaClaw operation in the following conversation."

const REASONING_ONLY_ASSISTANT = {
  role: "assistant",
  content: [{ type: "reasoning", text: "I should think about this.", providerMetadata: {} }],
}

const SYSTEM_PART = [{ type: "text", text: "You are a helpful assistant." }]

type AnyProtocol = Protocol<any, any, any, any>

interface Entry {
  readonly export: string
  readonly protocol: AnyProtocol
}

const hasProtocol = (value: unknown): value is { readonly protocol: AnyProtocol } =>
  typeof value === "object" &&
  value !== null &&
  "protocol" in value &&
  typeof (value as { protocol?: { body?: unknown } }).protocol?.body === "object"

const entries: Entry[] = [
  ...Object.entries(Protocols).flatMap(([name, value]) =>
    hasProtocol(value) ? [{ export: name, protocol: value.protocol }] : [],
  ),
]

const EXPECTED: Record<string, { readonly field: string; readonly refusedBy: string }> = {
  OpenAIChat: { field: "messages", refusedBy: "openai-chat" },
  OpenAIResponses: { field: "input", refusedBy: "openai-responses" },
  AnthropicMessages: { field: "messages", refusedBy: "anthropic-messages" },
  Gemini: { field: "contents", refusedBy: "gemini" },
}

const refusalOf = (protocol: AnyProtocol, request: LLMRequest) =>
  Effect.runSync(protocol.body.from(request).pipe(Effect.flip))

describe("no protocol sends an empty conversation (the guard's own check)", () => {
  test("the enumeration really found protocols — a zero-length loop proves nothing", () => {
    expect(entries.length).toBeGreaterThanOrEqual(4)
    expect(entries.map((entry) => entry.export).sort()).toEqual([
      "AnthropicMessages",
      "Gemini",
      "OpenAIChat",
      "OpenAIResponses",
    ])
  })

  test("openai-compatible-chat inherits the guard BY IDENTITY — it declares no protocol of its own", () => {
    expect(Protocols.OpenAICompatibleChat.route.body).toBe(Protocols.OpenAIChat.protocol.body)
  })

  test("every discovered protocol has a pinned expectation — a new one cannot slip through untested", () => {
    expect(entries.map((entry) => entry.export).sort()).toEqual(Object.keys(EXPECTED).sort())
  })

  for (const entry of entries) {
    const expected = EXPECTED[entry.export] ?? { field: "<unpinned>", refusedBy: "<unpinned>" }

    test(`${entry.export}: declares its wire's own field name (\`${expected.field}\`)`, () => {
      expect(entry.protocol.body.conversation.name).toBe(expected.field)
    })

    test(`${entry.export}: a request with no messages and no system follows its pinned empty-input rule`, () => {
      if (entry.export === "OpenAIChat") {
        const body = Effect.runSync(entry.protocol.body.from(raw({})))
        expect(entry.protocol.body.conversation.read(body)).toEqual([{ role: "user", content: MISSING_USER_QUERY }])
        return
      }
      const error = refusalOf(entry.protocol, raw({}))
      expect(error).toBeInstanceOf(LLMError)
      expect(error.reason._tag).toBe("InvalidRequest")
      expect(error.reason.message).toContain(`${expected.refusedBy} has nothing to send: \`${expected.field}\``)
      expect(error.reason.message).toContain("0 message(s) and 0 system part(s)")
    })

    test(`${entry.export}: CONTROL — one ordinary user turn compiles, so the guard is not always-on`, () => {
      const body = Effect.runSync(entry.protocol.body.from(raw({ messages: [USER_TURN] })))
      expect(entry.protocol.body.conversation.read(body).length).toBeGreaterThan(0)
    })
  }
})

describe("the measured case — a session with zero user messages", () => {
  test("openai-chat: a lone reasoning-only assistant lowers to the harness query", () => {
    const body = Effect.runSync(
      Protocols.OpenAIChat.protocol.body.from(raw({ messages: [REASONING_ONLY_ASSISTANT] })),
    )
    expect(body.messages).toEqual([{ role: "user", content: MISSING_USER_QUERY }])
  })

  test("openai-chat: the harness query follows the system prompt when the assistant lowers away", () => {
    const body = Effect.runSync(
      Protocols.OpenAIChat.protocol.body.from(raw({ messages: [REASONING_ONLY_ASSISTANT], system: SYSTEM_PART })),
    )
    expect(body.messages).toEqual([
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: MISSING_USER_QUERY },
    ])
  })

  test("anthropic-messages: a system prompt alone is STILL refused — `system` is its own top-level field", () => {
    const error = refusalOf(Protocols.AnthropicMessages.protocol, raw({ system: SYSTEM_PART }))
    expect(error.reason._tag).toBe("InvalidRequest")
    expect(error.reason.message).toContain("`messages` is empty after lowering 0 message(s) and 1 system part(s)")
  })

  test("openai-chat: a system prompt alone receives the harness query", () => {
    const body = Effect.runSync(Protocols.OpenAIChat.protocol.body.from(raw({ system: SYSTEM_PART })))
    expect(body.messages).toEqual([
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: MISSING_USER_QUERY },
    ])
  })

  test("anthropic-messages: a reasoning-only assistant is NOT dropped here — the per-wire ruling is intact", () => {
    const body = Effect.runSync(
      Protocols.AnthropicMessages.protocol.body.from(raw({ messages: [REASONING_ONLY_ASSISTANT] })),
    )
    expect(body.messages).toHaveLength(1)
  })
})

describe("reachable through the PUBLIC surface — the reason this needed a guard at all", () => {
  const route = OpenAIChat_route()

  function OpenAIChat_route() {
    return Protocols.OpenAIChat.route.with({
      endpoint: { baseURL: "https://api.openai.test/v1/" },
      auth: Auth.bearer("test"),
    })
  }

  test("LLMClient.prepare supplies a harness query — plugins and the SDK reach this public surface", () => {
    const prepared = Effect.runSync(
      LLMClient.prepare<Protocols.OpenAIChat.OpenAIChatBody>(
        LLM.request({ model: route.model({ id: "test-model" }) }),
      ),
    )
    expect(prepared.body.messages).toEqual([{ role: "user", content: MISSING_USER_QUERY }])
  })

  test("CONTROL — the same public call with a prompt prepares a body", () => {
    const prepared = Effect.runSync(
      LLMClient.prepare<Protocols.OpenAIChat.OpenAIChatBody>(
        LLM.request({ model: route.model({ id: "test-model" }), prompt: "Say hello." }),
      ),
    )
    expect(prepared.body.messages).toHaveLength(1)
  })
})
