import { describe, expect, test } from "bun:test"
import { Duration, Effect } from "effect"
import { HttpClient, HttpClientResponse } from "effect/unstable/http"
import { ProviderCapability } from "@novaclaw/core/provider-capability"
import { probeCapabilities, probeLimits } from "../../src/server/routes/instance/httpapi/handlers/provider"


const run = async (
  replies: ReadonlyArray<Response>,
  options: {
    readonly wire?: "openai-chat" | "openai-responses" | "anthropic-messages"
    readonly chat?: ProviderCapability.Outcome
    readonly limits?: { readonly timeout: Duration.Duration; readonly maxTokens: number }
  } = {},
) => {
  const sent: Array<Record<string, unknown>> = []
  const urls: Array<string> = []
  let next = 0
  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      urls.push(request.url)
      const body = yield* Effect.promise(async () => {
        const raw = (request as { body?: { body?: unknown } }).body?.body
        try {
          return JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw as never)) as Record<
            string,
            unknown
          >
        } catch {
          return {}
        }
      })
      sent.push(body)
      const reply = replies[next++] ?? new Response("{}", { status: 200 })
      return HttpClientResponse.fromWeb(request, reply)
    }),
  )
  const report = await Effect.runPromise(
    probeCapabilities(client, {
      baseURL: "http://model.test/v1",
      modelID: "served-id",
      wire: options.wire ?? "openai-chat",
      headers: {},
      chat: options.chat ?? { kind: "supported" },
      ...(options.limits === undefined ? {} : { limits: options.limits }),
    }),
  )
  return { report, sent, urls }
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })

const message = (content: string, finish = "stop") =>
  json({ choices: [{ message: { content }, finish_reason: finish }] })

const nativeCall = (args: unknown) =>
  json({
    choices: [
      {
        message: {
          content: null,
          tool_calls: [{ function: { name: ProviderCapability.CAPTURE_TOOL.name, arguments: JSON.stringify(args) } }],
        },
        finish_reason: "tool_calls",
      },
    ],
  })

const GOOD_ARGS = { label: "x", count: 3, nested: { left: "a", right: "b" } }

describe("what the negotiation asks", () => {
  test("three rungs, and the tool one offers ONLY the capture-only tool", async () => {
    const { sent } = await run([message('{"ok":true}'), nativeCall(GOOD_ARGS), message("{}")])
    expect(sent).toHaveLength(3)
    expect(sent[0]?.["response_format"]).toEqual({ type: "json_object" })
    const tools = sent[1]?.["tools"] as Array<{ function: { name: string } }>
    expect(tools.map((t) => t.function.name)).toEqual([ProviderCapability.CAPTURE_TOOL.name])
    expect(sent[2]?.["tools"]).toBeUndefined()
  })

  test("🔴 every rung asks for room a reasoning model needs before its first token", async () => {
    const { sent } = await run([message('{"ok":true}'), nativeCall(GOOD_ARGS), message("{}")])
    for (const body of sent) expect(body["max_tokens"]).toBeGreaterThanOrEqual(256)
  })
})

describe("mapping a response onto a rung", () => {
  test("a healthy endpoint reads native", async () => {
    const { report } = await run([message('{"ok":true}'), nativeCall(GOOD_ARGS), message("{}")])
    expect(report.choice).toBe("native")
    expect(report.outcomes.json.kind).toBe("supported")
    expect(report.outcomes["native-tools"].kind).toBe("supported")
  })

  test("🔴 a spent-and-empty completion is a FAULT on the rung, not a missing capability", async () => {
    const spent = json({ choices: [{ message: { content: null }, finish_reason: "length" }] })
    const { report } = await run([spent, nativeCall(GOOD_ARGS), message("{}")])
    expect(report.outcomes.json).toMatchObject({ kind: "unknown", fault: "budget" })
    expect(report.choice).toBe("native")
  })

  test("🔴 the native rung checks the CALL before the budget — a native answer has empty content", async () => {
    const { report } = await run([
      message('{"ok":true}'),
      json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  function: {
                    name: ProviderCapability.CAPTURE_TOOL.name,
                    arguments: JSON.stringify(GOOD_ARGS),
                  },
                },
              ],
            },
            finish_reason: "length",
          },
        ],
      }),
      message("{}"),
    ])
    expect(report.outcomes["native-tools"].kind).toBe("supported")
  })

  test("🔴 a 4xx that NAMES the rejected parameter is unsupported; anything else is unknown", async () => {
    const named = await run([
      json({ error: "unknown parameter: response_format" }, 400),
      json({ error: "unsupported field: tools" }, 400),
      message("{}"),
    ])
    expect(named.report.outcomes.json.kind).toBe("unsupported")
    expect(named.report.outcomes["native-tools"].kind).toBe("unsupported")

    const vague = await run([json({ error: "bad request" }, 400), json({ error: "bad request" }, 400), message("{}")])
    expect(vague.report.outcomes.json).toMatchObject({ kind: "unknown", fault: "http" })
    expect(vague.report.choice).toBe("unknown")
  })

  test("the prompted rung recovers a bare-JSON call, which is what the runner reads", async () => {
    const { report } = await run([
      message('{"ok":true}'),
      message("I would rather not."),
      message(`{"name":"${ProviderCapability.CAPTURE_TOOL.name}","arguments":${JSON.stringify(GOOD_ARGS)}}`),
    ])
    expect(report.outcomes["native-tools"].kind).toBe("unsupported")
    expect(report.outcomes["text-tools"].kind).toBe("supported")
    expect(report.choice).toBe("prompted")
  })

  test("🔴 a tool call naming something never offered fails the rung by name", async () => {
    const { report } = await run([
      message('{"ok":true}'),
      json({
        choices: [
          {
            message: { content: null, tool_calls: [{ function: { name: "get_weather", arguments: "{}" } }] },
            finish_reason: "tool_calls",
          },
        ],
      }),
      message("nope"),
    ])
    expect(report.outcomes["native-tools"]).toMatchObject({
      kind: "unsupported",
      detail: expect.stringContaining("never offered"),
    })
  })
})

describe("which serving process answered", () => {
  test("🔴 it is read off a response the probe ALREADY made, never a fourth request", () => {
    return run([
      json({
        choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
        system_fingerprint: "vllm-x-a44fe734",
      }),
      nativeCall(GOOD_ARGS),
      message("{}"),
    ]).then(({ report, sent }) => {
      expect(sent).toHaveLength(3)
      expect((report as { servedBy?: string }).servedBy).toBe("vllm-x-a44fe734")
    })
  })

  test("the FIRST rung to report it settles it", async () => {
    const { report } = await run([
      json({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }], system_fingerprint: "first" }),
      json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { function: { name: ProviderCapability.CAPTURE_TOOL.name, arguments: JSON.stringify(GOOD_ARGS) } },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
        system_fingerprint: "second",
      }),
      message("{}"),
    ])
    expect((report as { servedBy?: string }).servedBy).toBe("first")
  })

  test("an endpoint that reports none says nothing", async () => {
    const { report } = await run([message('{"ok":true}'), nativeCall(GOOD_ARGS), message("{}")])
    expect((report as { servedBy?: string }).servedBy).toBeUndefined()
  })

  test("🔴 a SKIPPED negotiation carries no identity — nothing answered, so nothing served it", async () => {
    const { report } = await run([], { chat: { kind: "unknown", fault: "transport", detail: "timeout" } })
    expect((report as { servedBy?: string }).servedBy).toBeUndefined()
  })
})

describe("what it refuses to guess", () => {
  test("🔴 no chat means the rungs are NOT asked — the same failure three more times is not evidence", async () => {
    const { report, sent } = await run([], { chat: { kind: "unknown", fault: "transport", detail: "timeout" } })
    expect(sent).toHaveLength(0)
    for (const rung of ["json", "native-tools", "text-tools"] as const)
      expect(report.outcomes[rung]).toMatchObject({ kind: "unknown", fault: "not-attempted" })
    expect(report.choice).toBe("unknown")
  })
})

describe("the Anthropic messages wire", () => {
  const block = (blocks: ReadonlyArray<unknown>, stop = "end_turn") =>
    new Response(JSON.stringify({ content: blocks, stop_reason: stop }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  const say = (text: string, stop = "end_turn") => block([{ type: "text", text }], stop)
  const useTool = (name: string, input: unknown) => block([{ type: "tool_use", id: "tu_1", name, input }], "tool_use")
  const anth = { wire: "anthropic-messages" as const }

  test("🔴 it posts to /messages — the OpenAI path would 404 and read as a dead endpoint", async () => {
    const { urls } = await run([useTool(ProviderCapability.CAPTURE_TOOL.name, GOOD_ARGS), say("{}")], anth)
    expect(urls).toHaveLength(2)
    for (const url of urls) expect(url).toBe("http://model.test/v1/messages")
  })

  test("🔴 the JSON rung is NOT ASKED and NOT unsupported — this wire has no such parameter", async () => {
    const { report, sent } = await run([useTool(ProviderCapability.CAPTURE_TOOL.name, GOOD_ARGS), say("{}")], anth)
    expect(sent).toHaveLength(2)
    expect(report.outcomes.json).toMatchObject({ kind: "unknown", fault: "not-attempted" })
    expect(report.outcomes.json.kind === "unknown" && report.outcomes.json.detail).toContain("response-format")
    expect(report.choice).toBe("native")
  })

  test("the capture tool is offered in THIS wire's tool shape, and max_tokens is always present", async () => {
    const { sent } = await run([useTool(ProviderCapability.CAPTURE_TOOL.name, GOOD_ARGS), say("{}")], anth)
    const tools = sent[0]?.["tools"] as Array<Record<string, unknown>>
    expect(tools).toHaveLength(1)
    expect(tools[0]?.["name"]).toBe(ProviderCapability.CAPTURE_TOOL.name)
    expect(tools[0]?.["input_schema"]).toEqual(ProviderCapability.CAPTURE_TOOL.parameters)
    expect(tools[0]?.["function"]).toBeUndefined()
    for (const body of sent) expect(body["max_tokens"]).toBeGreaterThanOrEqual(256)
    expect(sent[1]?.["tools"]).toBeUndefined()
  })

  test("a tool_use block reads as native support", async () => {
    const { report } = await run([useTool(ProviderCapability.CAPTURE_TOOL.name, GOOD_ARGS), say("{}")], anth)
    expect(report.outcomes["native-tools"].kind).toBe("supported")
    expect(report.choice).toBe("native")
  })

  test("🔴 arguments arrive PARSED on this wire and still face the same argument reader", async () => {
    const { report } = await run([useTool(ProviderCapability.CAPTURE_TOOL.name, { label: "x" }), say("{}")], anth)
    expect(report.outcomes["native-tools"].kind).toBe("unsupported")
  })

  test("🔴 `max_tokens` is this wire's word for exhausted — a spent turn is a FAULT, not a verdict", async () => {
    const { report } = await run([block([], "max_tokens"), say("{}")], anth)
    expect(report.outcomes["native-tools"]).toMatchObject({ kind: "unknown", fault: "budget" })
  })

  test("the prompted rung recovers a bare-JSON call out of the text blocks", async () => {
    const { report } = await run(
      [
        say("I would rather not."),
        say(`{"name":"${ProviderCapability.CAPTURE_TOOL.name}","arguments":${JSON.stringify(GOOD_ARGS)}}`),
      ],
      anth,
    )
    expect(report.outcomes["native-tools"].kind).toBe("unsupported")
    expect(report.outcomes["text-tools"].kind).toBe("supported")
    expect(report.choice).toBe("prompted")
  })

  test("🔴 an OpenAI-shaped body from an Anthropic endpoint is MALFORMED, not a missing capability", async () => {
    const openAIShaped = new Response(
      JSON.stringify({ choices: [{ message: { content: "hi" }, finish_reason: "stop" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
    const { report } = await run([openAIShaped, openAIShaped], anth)
    expect(report.outcomes["native-tools"]).toMatchObject({ kind: "unknown", fault: "malformed" })
    expect(report.choice).toBe("unknown")
  })

  test("no chat still means the rungs are not asked, on this wire too", async () => {
    const { report, sent } = await run([], { ...anth, chat: { kind: "unknown", fault: "transport", detail: "x" } })
    expect(sent).toHaveLength(0)
    expect(report.choice).toBe("unknown")
  })
})

describe("the OpenAI responses wire", () => {
  const responses = (output: ReadonlyArray<unknown>, extra: Record<string, unknown> = {}) =>
    json({ object: "response", status: "completed", output, ...extra })
  const say = (text: string) => responses([{ type: "message", content: [{ type: "output_text", text }] }])
  const useTool = (name: string, args: unknown) =>
    responses([{ type: "function_call", name, arguments: JSON.stringify(args) }])
  const res = { wire: "openai-responses" as const }

  test("posts to /responses, offers the FLAT tool shape, and asks JSON via text.format", async () => {
    const { urls, sent } = await run([say('{"ok":true}'), useTool(ProviderCapability.CAPTURE_TOOL.name, GOOD_ARGS), say("{}")], res)
    for (const url of urls) expect(url).toBe("http://model.test/v1/responses")
    expect(sent[0]?.["text"]).toEqual({ format: { type: "json_object" } })
    const tools = sent[1]?.["tools"] as Array<Record<string, unknown>>
    expect(tools).toHaveLength(1)
    expect(tools[0]?.["type"]).toBe("function")
    expect(tools[0]?.["name"]).toBe(ProviderCapability.CAPTURE_TOOL.name)
    expect(tools[0]?.["function"]).toBeUndefined()
    expect(tools[0]?.["parameters"]).toEqual(ProviderCapability.CAPTURE_TOOL.parameters)
    for (const body of sent) expect(body["max_output_tokens"]).toBeGreaterThanOrEqual(256)
  })

  test("a function_call output item reads as native support", async () => {
    const { report } = await run([say('{"ok":true}'), useTool(ProviderCapability.CAPTURE_TOOL.name, GOOD_ARGS), say("{}")], res)
    expect(report.outcomes["native-tools"].kind).toBe("supported")
    expect(report.choice).toBe("native")
  })

  test("🔴 a spent reasoning pass is a budget FAULT, not a missing capability", async () => {
    const spent = responses([], { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } })
    const { report } = await run([spent, useTool(ProviderCapability.CAPTURE_TOOL.name, GOOD_ARGS), say("{}")], res)
    expect(report.outcomes.json).toMatchObject({ kind: "unknown", fault: "budget" })
    expect(report.choice).toBe("native")
  })

  test("the prompted rung recovers a bare-JSON call out of the output text", async () => {
    const { report } = await run(
      [
        say('{"ok":true}'),
        say("I would rather not."),
        say(`{"name":"${ProviderCapability.CAPTURE_TOOL.name}","arguments":${JSON.stringify(GOOD_ARGS)}}`),
      ],
      res,
    )
    expect(report.outcomes["native-tools"].kind).toBe("unsupported")
    expect(report.outcomes["text-tools"].kind).toBe("supported")
    expect(report.choice).toBe("prompted")
  })

  test("🔴 an OpenAI-chat-shaped body from this route is MALFORMED, not a missing capability", async () => {
    const { report } = await run([message("hi"), message("hi"), message("hi")], res)
    expect(report.outcomes["native-tools"]).toMatchObject({ kind: "unknown", fault: "malformed" })
    expect(report.choice).toBe("unknown")
  })
})

describe("the probe's own limits are a SETTING, not a constant", () => {
  test("🔴 the shipped defaults clear a MEASURED slow local model, with headroom", () => {
    const shipped = probeLimits(undefined)
    expect(Duration.toSeconds(shipped.timeout)).toBeGreaterThanOrEqual(90)
    expect(shipped.maxTokens).toBeGreaterThanOrEqual(256)
  })

  test("🔴 a stored value WINS over the shipped default, in both directions", () => {
    const raised = probeLimits({ capability_probe_timeout_ms: 600_000, capability_probe_max_tokens: 4096 } as never)
    expect(Duration.toMillis(raised.timeout)).toBe(600_000)
    expect(raised.maxTokens).toBe(4096)
  })

  test("the configured budget is what every rung actually asks for", () => {
    return run([message('{"ok":true}'), nativeCall(GOOD_ARGS), message("{}")], {
      limits: { timeout: Duration.seconds(120), maxTokens: 1234 },
    }).then(({ sent }) => {
      for (const body of sent) expect(body["max_tokens"]).toBe(1234)
    })
  })
})
