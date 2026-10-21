import { describe, expect, test } from "bun:test"
import { ProviderCapability } from "@novaclaw/core/provider-capability"


const OFFERED = [ProviderCapability.CAPTURE_TOOL.name]

const wellFormed = {
  name: ProviderCapability.CAPTURE_TOOL.name,
  rawArguments: JSON.stringify({ label: "x", count: 3, nested: { left: "a", right: "b" } }),
}

describe("judging a tool call", () => {
  test("a complete call with its nested object intact is supported", () => {
    expect(ProviderCapability.readToolCall(wellFormed, OFFERED).kind).toBe("supported")
  })

  test("🔴 a call naming a tool that was never offered is UNSUPPORTED, and says why", () => {
    const outcome = ProviderCapability.readToolCall({ ...wellFormed, name: "get_weather" }, OFFERED)
    expect(outcome.kind).toBe("unsupported")
    expect(outcome.kind === "unsupported" && outcome.detail).toContain("never offered")
  })

  test("no call at all is unsupported, not a fault", () => {
    expect(ProviderCapability.readToolCall(undefined, OFFERED).kind).toBe("unsupported")
  })

  test("a truncated call is unsupported", () => {
    const truncated = { ...wellFormed, rawArguments: '{"label":"x","count":3,"nes' }
    const outcome = ProviderCapability.readToolCall(truncated, OFFERED)
    expect(outcome.kind).toBe("unsupported")
    expect(outcome.kind === "unsupported" && outcome.detail).toContain("JSON")
  })

  test("🔴 a call that drops arguments is caught — the multi-argument failure", () => {
    const outcome = ProviderCapability.readToolCall(
      { ...wellFormed, rawArguments: JSON.stringify({ label: "x" }) },
      OFFERED,
    )
    expect(outcome.kind).toBe("unsupported")
    expect(outcome.kind === "unsupported" && outcome.detail).toContain("count")
  })

  test("🔴 a FLATTENED nested argument is caught — a required-keys check alone calls it healthy", () => {
    const flattened = { ...wellFormed, rawArguments: JSON.stringify({ label: "x", count: 3, nested: "left=a" }) }
    const outcome = ProviderCapability.readToolCall(flattened, OFFERED)
    expect(outcome.kind).toBe("unsupported")
    expect(outcome.kind === "unsupported" && outcome.detail).toContain("flattened")
  })

  test("a nested object that lost a field is caught", () => {
    const partial = { ...wellFormed, rawArguments: JSON.stringify({ label: "x", count: 3, nested: { left: "a" } }) }
    expect(ProviderCapability.readToolCall(partial, OFFERED).kind).toBe("unsupported")
  })
})

describe("recovering a tool call from text", () => {

  test("the hermes shape the decoder already recovers is supported, fence and prose included", () => {
    const content =
      'Sure, here you go:\n```\n<tool_call>{"name":"nova_probe_capture","arguments":{"label":"x","count":1,"nested":{"left":"a","right":"b"}}}</tool_call>\n```'
    const call = ProviderCapability.recoverTextToolCall(content, OFFERED)
    expect(call?.name).toBe("nova_probe_capture")
    expect(ProviderCapability.readToolCall(call, OFFERED).kind).toBe("supported")
  })

  test("a bare JSON object naming an offered tool is recovered too", () => {
    const call = ProviderCapability.recoverTextToolCall(
      '{"name":"nova_probe_capture","arguments":{"label":"x","count":1,"nested":{"left":"a","right":"b"}}}',
      OFFERED,
    )
    expect(ProviderCapability.readToolCall(call, OFFERED).kind).toBe("supported")
  })

  test("🔴 prose with angle brackets is NOT a call", () => {
    expect(
      ProviderCapability.recoverTextToolCall("I would call it, but here is `<vector>` instead", OFFERED),
    ).toBeUndefined()
  })

  test("a call naming a tool that was never offered recovers NOTHING", () => {
    const call = ProviderCapability.recoverTextToolCall(
      '<tool_call>{"name":"get_weather","arguments":{"city":"Berlin"}}</tool_call>',
      OFFERED,
    )
    expect(call).toBeUndefined()
    expect(ProviderCapability.readToolCall(call, OFFERED).kind).toBe("unsupported")
  })

  test("a recovered call that DROPPED arguments still fails the payload check", () => {
    const call = ProviderCapability.recoverTextToolCall(
      '<tool_call>{"name":"nova_probe_capture","arguments":{"label":"x"}}</tool_call>',
      OFFERED,
    )
    expect(call).toBeDefined()
    const outcome = ProviderCapability.readToolCall(call, OFFERED)
    expect(outcome.kind).toBe("unsupported")
    expect(outcome.kind === "unsupported" && outcome.detail).toContain("count")
  })
})

describe("a failure is not a capability", () => {
  const read = (): ProviderCapability.Outcome => ({ kind: "supported" })

  test("🔴 auth, transport and an opaque HTTP error are UNKNOWN, each with its own fault", () => {
    const auth = ProviderCapability.outcomeOf({ kind: "http", status: 401, body: "nope" }, { read })
    const transport = ProviderCapability.outcomeOf({ kind: "transport", detail: "ECONNRESET" }, { read })
    const http = ProviderCapability.outcomeOf({ kind: "http", status: 502, body: "<html>proxy</html>" }, { read })
    expect(auth).toMatchObject({ kind: "unknown", fault: "auth" })
    expect(transport).toMatchObject({ kind: "unknown", fault: "transport" })
    expect(http).toMatchObject({ kind: "unknown", fault: "http" })
  })

  test("🔴 a 4xx that NAMES the rejected parameter is evidence, and is unsupported", () => {
    const outcome = ProviderCapability.outcomeOf(
      { kind: "http", status: 400, body: '{"error":"unknown parameter: tools"}' },
      { parameter: "tools", read },
    )
    expect(outcome).toMatchObject({ kind: "unsupported" })
  })

  test("a 4xx that merely mentions the parameter is NOT evidence", () => {
    const outcome = ProviderCapability.outcomeOf(
      { kind: "http", status: 400, body: "your tools request had a bad message role" },
      { parameter: "tools", read },
    )
    expect(outcome).toMatchObject({ kind: "unknown", fault: "http" })
  })
})

describe("a spent budget is a fault, not a verdict", () => {
  test("🔴 empty content with a length finish is NOT evidence about the endpoint", () => {
    expect(ProviderCapability.spentWithoutAnswering({ content: "", finishReason: "length" })).toBe(true)
    expect(ProviderCapability.spentWithoutAnswering({ content: "   ", finishReason: "length" })).toBe(true)
  })

  test("a length finish WITH content is an ordinary truncation, not a fault", () => {
    expect(ProviderCapability.spentWithoutAnswering({ content: '{"ok":tr', finishReason: "length" })).toBe(false)
  })

  test("an empty answer that stopped NORMALLY is the endpoint's own answer", () => {
    expect(ProviderCapability.spentWithoutAnswering({ content: "", finishReason: "stop" })).toBe(false)
    expect(ProviderCapability.spentWithoutAnswering({ content: "" })).toBe(false)
  })
})

describe("choosing the rung", () => {
  const outcomes = (
    over: Partial<Record<ProviderCapability.Capability, ProviderCapability.Outcome>>,
  ): Record<ProviderCapability.Capability, ProviderCapability.Outcome> => ({
    chat: { kind: "supported" },
    json: { kind: "supported" },
    "native-tools": { kind: "supported" },
    "text-tools": { kind: "supported" },
    ...over,
  })

  test("native when the native channel works", () => {
    expect(ProviderCapability.report(outcomes({})).choice).toBe("native")
  })

  test("prompted when native is measured unusable and text works", () => {
    const result = ProviderCapability.report(
      outcomes({ "native-tools": { kind: "unsupported", detail: "dropped count" } }),
    )
    expect(result.choice).toBe("prompted")
    expect(result.rationale).toContain("dropped count")
  })

  test("chat-only ONLY when both tool rungs were measured", () => {
    const result = ProviderCapability.report(
      outcomes({
        "native-tools": { kind: "unsupported", detail: "no call" },
        "text-tools": { kind: "unsupported", detail: "no call" },
      }),
    )
    expect(result.choice).toBe("chat-only")
  })

  test("🔴 an unmeasured tool rung is UNKNOWN, never chat-only", () => {
    const result = ProviderCapability.report(
      outcomes({
        "native-tools": { kind: "unknown", fault: "auth", detail: "401" },
        "text-tools": { kind: "unsupported", detail: "no call" },
      }),
    )
    expect(result.choice).toBe("unknown")
    expect(result.rationale).toContain("could not be measured")
  })

  test("no chat means nothing was measured at all", () => {
    const result = ProviderCapability.report(
      outcomes({
        chat: { kind: "unknown", fault: "transport", detail: "timeout" },
        "native-tools": { kind: "unknown", fault: "not-attempted", detail: "x" },
        "text-tools": { kind: "unknown", fault: "not-attempted", detail: "x" },
      }),
    )
    expect(result.choice).toBe("unknown")
  })
})

describe("the fingerprint", () => {
  test("🔴 the TEMPLATE is part of it — same URL, same model, different tool channel", () => {
    const base = { endpoint: "http://host:8010/v1", model: "holo3.1", protocol: "openai-chat" }
    expect(ProviderCapability.fingerprint({ ...base, template: "a" })).not.toBe(
      ProviderCapability.fingerprint({ ...base, template: "b" }),
    )
  })

  test("a trailing slash is not a different endpoint", () => {
    const a = ProviderCapability.fingerprint({ endpoint: "http://h/v1/", model: "m", protocol: "p" })
    const b = ProviderCapability.fingerprint({ endpoint: "http://h/v1", model: "m", protocol: "p" })
    expect(a).toBe(b)
  })
})

describe("reading the serving identity off a finished turn", () => {
  test("the `openai` namespace's `system_fingerprint` is the identity", () => {
    expect(ProviderCapability.servingIdentityOf({ openai: { system_fingerprint: "vllm-0.9.2-a44fe734" } })).toBe(
      "vllm-0.9.2-a44fe734",
    )
  })

  test("🔴 an EMPTY string is not an identity", () => {
    expect(ProviderCapability.servingIdentityOf({ openai: { system_fingerprint: "" } })).toBeUndefined()
  })

  test("absent metadata, another vendor's namespace, and a non-string all read as nothing", () => {
    expect(ProviderCapability.servingIdentityOf(undefined)).toBeUndefined()
    expect(ProviderCapability.servingIdentityOf({})).toBeUndefined()
    expect(ProviderCapability.servingIdentityOf({ anthropic: { system_fingerprint: "x" } })).toBeUndefined()
    expect(ProviderCapability.servingIdentityOf({ openai: { system_fingerprint: 42 } })).toBeUndefined()
    expect(ProviderCapability.servingIdentityOf({ openai: {} })).toBeUndefined()
  })
})

describe("each wire reads its own envelope and nobody else's", () => {
  const openai = ProviderCapability.WIRES["openai-chat"]
  const anthropic = ProviderCapability.WIRES["anthropic-messages"]
  const responses = ProviderCapability.WIRES["openai-responses"]
  const chatBody = { choices: [{ message: { content: "hi" }, finish_reason: "stop" }] }
  const messagesBody = { content: [{ type: "text", text: "hi" }], stop_reason: "end_turn" }
  const responsesBody = { object: "response", status: "completed", output: [{ type: "message" }] }

  test("🔴 each wire REFUSES the others' envelopes — a gateway's reply is not the model's answer", () => {
    expect(openai.answered(chatBody)).toBe(true)
    expect(openai.answered(messagesBody)).toBe(false)
    expect(openai.answered(responsesBody)).toBe(false)
    expect(anthropic.answered(messagesBody)).toBe(true)
    expect(anthropic.answered(chatBody)).toBe(false)
    expect(anthropic.answered(responsesBody)).toBe(false)
    expect(responses.answered(responsesBody)).toBe(true)
    expect(responses.answered(chatBody)).toBe(false)
    expect(responses.answered(messagesBody)).toBe(false)
  })

  test("🔴 'stopped at the ceiling' is a different WORD on each wire", () => {
    expect(openai.exhausted({ choices: [{ message: {}, finish_reason: "length" }] })).toBe(true)
    expect(openai.exhausted({ choices: [{ message: {}, finish_reason: "max_tokens" }] })).toBe(false)
    expect(anthropic.exhausted({ content: [], stop_reason: "max_tokens" })).toBe(true)
    expect(anthropic.exhausted({ content: [], stop_reason: "length" })).toBe(false)
    expect(responses.exhausted({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } })).toBe(true)
    expect(responses.exhausted({ status: "completed", incomplete_details: null })).toBe(false)
    expect(responses.exhausted({ status: "incomplete", incomplete_details: { reason: "content_filter" } })).toBe(false)
  })

  test("Responses text is JOINED across message parts — one part is not the answer", () => {
    const split = {
      output: [
        { type: "reasoning", summary: [] },
        {
          type: "message",
          content: [
            { type: "output_text", text: '{"ok":' },
            { type: "output_text", text: "true}" },
          ],
        },
      ],
    }
    expect(responses.text(split)).toBe('{"ok":true}')
  })

  test("Anthropic text is JOINED across blocks — one block is not the answer", () => {
    const split = {
      content: [
        { type: "text", text: '{"ok":' },
        { type: "text", text: "true}" },
      ],
    }
    expect(anthropic.text(split)).toBe('{"ok":true}')
    const thought = {
      content: [
        { type: "thinking", thinking: "hmm" },
        { type: "text", text: "answer" },
      ],
    }
    expect(anthropic.text(thought)).toBe("answer")
  })

  test("a parsed Anthropic tool input is re-encoded for the ONE argument reader", () => {
    const call = anthropic.toolCall({
      content: [{ type: "tool_use", id: "tu_1", name: "nova_probe_capture", input: { label: "x" } }],
    })
    expect(call?.name).toBe("nova_probe_capture")
    expect(JSON.parse(call?.rawArguments ?? "{}")).toEqual({ label: "x" })
  })

  test("a Responses function_call item carries its arguments as a JSON string, like the chat wire", () => {
    const call = responses.toolCall({
      output: [{ type: "function_call", name: "nova_probe_capture", arguments: '{"label":"x"}' }],
    })
    expect(call?.name).toBe("nova_probe_capture")
    expect(JSON.parse(call?.rawArguments ?? "{}")).toEqual({ label: "x" })
    expect(responses.toolCall({ output: [{ type: "reasoning", summary: [] }] })).toBeUndefined()
  })

  test("🔴 only the Anthropic wire LACKS a JSON-mode parameter, and that asymmetry is the point", () => {
    expect(openai.jsonMode?.parameter).toBe("response_format")
    expect(responses.jsonMode?.parameter).toBe("text.format")
    expect(anthropic.jsonMode).toBeUndefined()
  })
})
