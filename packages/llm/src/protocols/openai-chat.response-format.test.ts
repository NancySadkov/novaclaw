import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Effect } from "effect"
import { LLM } from ".."
import { Auth, LLMClient } from "../route"
import { Endpoint } from "../route/endpoint"
import { HttpTransport } from "../route/transport"
import type { LLMRequest } from "../schema"
import { OpenAIChat } from "./openai-chat"


const request = (patch: Record<string, unknown>) =>
  ({
    model: { id: "qwen3.6-35b" },
    system: [],
    messages: [{ role: "user", content: [{ type: "text", text: "Say hello." }] }],
    tools: [],
    ...patch,
  }) as unknown as LLMRequest

const body = (patch: Record<string, unknown>) =>
  Effect.runSync(OpenAIChat.protocol.body.from(request(patch))) as Record<string, unknown>

const ANSWER_SCHEMA = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
} as const

const preparedBody = (input: Partial<Omit<Parameters<typeof LLM.request>[0], "model" | "prompt">>) =>
  Effect.runSync(
    LLMClient.prepare<OpenAIChat.OpenAIChatBody>(
      LLM.request({
        model: OpenAIChat.route
          .with({ endpoint: { baseURL: "https://api.openai.test/v1/" }, auth: Auth.bearer("test") })
          .model({ id: "qwen3.6-35b" }),
        prompt: "Say hello.",
        ...input,
      } as Parameters<typeof LLM.request>[0]),
    ),
  ).body as Record<string, unknown>

const overlaidBody = (http: Record<string, unknown>) =>
  Effect.runSync(
    HttpTransport.jsonRequestParts({
      body: { model: "qwen3.6-35b", messages: [], stream: true },
      request: request({ http: { body: http } }),
      endpoint: Endpoint.path("/chat/completions", { baseURL: "https://api.openai.test/v1" }),
      auth: Auth.none,
      encodeBody: (value) => JSON.stringify(value),
    }),
  ).jsonBody as Record<string, unknown>

describe("openai-chat — responseFormat reaches the wire (S5)", () => {
  test("json: response_format is built from LLMRequest.responseFormat", () => {
    const result = body({ responseFormat: { type: "json", schema: ANSWER_SCHEMA } })
    expect(result.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "novaclaw_response", schema: ANSWER_SCHEMA },
    })
  })

  test("NEGATIVE CONTROL: absent when nobody asks — api.openai.com requests unchanged", () => {
    const result = body({ generation: { temperature: 0.7 } })
    expect("response_format" in result).toBe(false)
  })

  test("text: the explicit no-constraint member is expressible", () => {
    expect(body({ responseFormat: { type: "text" } }).response_format).toEqual({ type: "text" })
  })

  test("the caller's schema travels VERBATIM — no projection, no injected keys", () => {
    const nested = { type: "object", properties: { a: { anyOf: [{ type: "string" }, { type: "null" }] } } }
    const result = body({ responseFormat: { type: "json", schema: nested } }) as {
      response_format: { json_schema: { schema: unknown } }
    }
    expect(result.response_format.json_schema.schema).toEqual(nested)
  })

  test("`strict` is NOT sent — a strict-subset violation would be a hard 400 every turn", () => {
    const result = body({ responseFormat: { type: "json", schema: ANSWER_SCHEMA } }) as {
      response_format: { json_schema: Record<string, unknown> }
    }
    expect("strict" in result.response_format.json_schema).toBe(false)
  })

  test("an UNEXPRESSIBLE member is refused BY NAME, never silently dropped (ruling 2)", () => {
    const error = Effect.runSync(
      OpenAIChat.protocol.body
        .from(
          request({
            responseFormat: { type: "tool", tool: { name: "write", description: "", inputSchema: {} } },
          }),
        )
        .pipe(Effect.flip),
    )
    expect(error.reason).toMatchObject({ _tag: "InvalidRequest" })
    expect(String((error.reason as { message: string }).message)).toContain("responseFormat `tool`")
  })
})

describe("openai-chat — S5 survives the body schema and the overlay denylist", () => {
  test("response_format survives the FULL prepare path (schema decode + transport)", () => {
    const result = preparedBody({ responseFormat: { type: "json", schema: ANSWER_SCHEMA } })
    expect(result.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "novaclaw_response", schema: ANSWER_SCHEMA },
    })
  })

  test("NEGATIVE CONTROL: unset stays unset all the way through prepare", () => {
    expect("response_format" in preparedBody({})).toBe(false)
  })

  test("an http.body overlay of response_format is still REFUSED — exactly one source of truth", () => {
    const error = Effect.runSync(
      LLMClient.prepare(
        LLM.request({
          model: OpenAIChat.route
            .with({ endpoint: { baseURL: "https://api.openai.test/v1/" }, auth: Auth.bearer("test") })
            .model({ id: "qwen3.6-35b" }),
          prompt: "Say hello.",
          http: { body: { response_format: { type: "json_object" } } },
        }),
      ).pipe(Effect.flip),
    )
    expect(error.reason).toMatchObject({
      _tag: "InvalidRequest",
      message: "http.body cannot overlay protocol-owned field(s): response_format",
    })
  })

  test("ruling 10 clause 1: an ENGINE-SPECIFIC grammar rides the open runtime store, no code", () => {
    const grammar = 'root ::= "{" ws "\\"answer\\"" ws ":" ws string ws "}"'
    expect(overlaidBody({ grammar, guided_regex: "[0-9]+" }).grammar).toBe(grammar)
    expect(overlaidBody({ grammar, guided_regex: "[0-9]+" }).guided_regex).toBe("[0-9]+")
  })

  test("NEGATIVE CONTROL for the same path: response_format in that overlay is refused", () => {
    const error = Effect.runSync(
      Effect.flip(
        HttpTransport.jsonRequestParts({
          body: { model: "qwen3.6-35b", messages: [], stream: true },
          request: request({ http: { body: { response_format: { type: "json_object" } } } }),
          endpoint: Endpoint.path("/chat/completions", { baseURL: "https://api.openai.test/v1" }),
          auth: Auth.none,
          encodeBody: (value) => JSON.stringify(value),
        }),
      ),
    )
    expect(error.reason).toMatchObject({
      _tag: "InvalidRequest",
      message: "http.body cannot overlay protocol-owned field(s): response_format",
    })
  })
})

describe("openai-chat — S5 asks, and assumes nothing (ruling 2)", () => {
  test("the decode side is bit-identical with and without a constraint", () => {
    const tools = [{ name: "write", description: "", inputSchema: {} }]
    const withConstraint = OpenAIChat.protocol.stream.initial(
      request({ tools, responseFormat: { type: "json", schema: ANSWER_SCHEMA } }),
    )
    const without = OpenAIChat.protocol.stream.initial(request({ tools }))
    expect(withConstraint).toEqual(without)
    expect(withConstraint.allowedToolNames).toEqual(["write"])
  })

  test("a constrained request still carries its tools and tool_choice unchanged", () => {
    const result = body({
      tools: [{ name: "write", description: "d", inputSchema: { type: "object" } }],
      toolChoice: { type: "auto" },
      responseFormat: { type: "json", schema: ANSWER_SCHEMA },
    })
    expect(result.tool_choice).toBe("auto")
    expect(Array.isArray(result.tools) && (result.tools as unknown[]).length).toBe(1)
  })
})

const PROTOCOLS_THAT_DROP_RESPONSE_FORMAT = [
  "anthropic-messages.ts",
  "gemini.ts",
  "openai-responses.ts",
] as const

describe("S5 — the silent-drop ledger (can only shrink)", () => {
  for (const file of PROTOCOLS_THAT_DROP_RESPONSE_FORMAT) {
    test(`${file} still ignores responseFormat — implement it, then delete this line`, () => {
      expect(readFileSync(join(import.meta.dir, file), "utf8")).not.toContain("responseFormat")
    })
  }

  test("the ledger is complete: every protocol except the one S5 implements", () => {
    expect(PROTOCOLS_THAT_DROP_RESPONSE_FORMAT.length).toBe(3)
    expect([...PROTOCOLS_THAT_DROP_RESPONSE_FORMAT]).not.toContain("openai-chat.ts")
  })
})
