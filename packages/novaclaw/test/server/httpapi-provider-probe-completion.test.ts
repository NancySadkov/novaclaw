import { afterEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { HttpClient, HttpClientResponse } from "effect/unstable/http"
import { ProviderSession } from "@novaclaw/core/session/runner/provider-session"
import {
  probeCompletion,
  probeCompletionLearningWire,
  probeCompletionWithAffinity,
  probeAcceptedReasoningEfforts,
} from "../../src/server/routes/instance/httpapi/handlers/provider"

const run = async (wire: "openai-chat" | "openai-responses" | "anthropic-messages", response: Response) => {
  const seen: string[] = []
  const client = HttpClient.make((request) => {
    seen.push(request.url)
    return Effect.succeed(HttpClientResponse.fromWeb(request, response))
  })
  const result = await Effect.runPromise(
    probeCompletion(client, { baseURL: "http://model.test/v1", modelID: "served-id", wire, headers: {} }),
  )
  return { result, seen }
}

describe("provider completion probe", () => {
  test("uses the OpenAI-compatible generation route and validates choices", async () => {
    const { result, seen } = await run(
      "openai-chat",
      new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    expect(seen).toEqual(["http://model.test/v1/chat/completions"])
    expect(result.kind).toBe("ok")
  })

  test("uses Anthropic messages and distinguishes malformed generation from discovery", async () => {
    const { result, seen } = await run(
      "anthropic-messages",
      new Response(JSON.stringify({ unexpected: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    expect(seen).toEqual(["http://model.test/v1/messages"])
    expect(result).toMatchObject({
      kind: "failed",
      status: "error",
      detail: expect.stringContaining("response format"),
    })
  })

  test("reports generation authentication separately", async () => {
    const { result } = await run("openai-chat", new Response("denied", { status: 401 }))
    expect(result).toMatchObject({ kind: "failed", status: "auth", detail: expect.stringContaining("Generation") })
  })

  test("uses the Responses route and validates the output envelope", async () => {
    const { result, seen } = await run(
      "openai-responses",
      new Response(JSON.stringify({ object: "response", status: "incomplete", output: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    expect(seen).toEqual(["http://model.test/v1/responses"])
    expect(result.kind).toBe("ok")
  })

  test("🔴 a chat-shaped body on the Responses route is a format failure, not a success", async () => {
    const { result } = await run(
      "openai-responses",
      new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    )
    expect(result).toMatchObject({
      kind: "failed",
      status: "error",
      detail: expect.stringContaining("response format"),
    })
  })
})

describe("a completion probe proves generation, not just an answer", () => {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

  test("🔴 a 200 with no choices, or choices that say nothing, is a failed probe", async () => {
    for (const body of [
      { choices: [] },
      { choices: [{ message: { role: "assistant", content: "" }, finish_reason: "stop" }] },
      { choices: [{ message: { role: "assistant", content: null } }], usage: { completion_tokens: 0 } },
    ]) {
      const { result } = await run("openai-chat", json(body))
      expect(result).toMatchObject({ kind: "failed", status: "error", detail: expect.stringContaining("no tokens") })
    }
  })

  test("a thinking model whose one token the reasoning parser swallowed still proves generation", async () => {
    for (const body of [
      { choices: [{ message: { content: null }, finish_reason: "length" }] },
      { choices: [{ message: { content: null } }], usage: { completion_tokens: 1 } },
      { choices: [{ message: { content: null, reasoning_content: "hm" } }] },
    ]) {
      const { result } = await run("openai-chat", json(body))
      expect(result.kind).toBe("ok")
    }
  })

  test("Anthropic and Responses answers must carry output too", async () => {
    expect((await run("anthropic-messages", json({ content: [], stop_reason: "end_turn" }))).result.kind).toBe("failed")
    expect((await run("anthropic-messages", json({ content: [{ type: "text", text: "OK" }] }))).result.kind).toBe("ok")
    expect((await run("openai-responses", json({ status: "completed", output: [] }))).result.kind).toBe("failed")
    expect(
      (
        await run(
          "openai-responses",
          json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "OK" }] }] }),
        )
      ).result.kind,
    ).toBe("ok")
  })
})

describe("provider completion probe session affinity", () => {
  afterEach(() => ProviderSession.clearAffinity())

  const MISSING = (header: string) =>
    JSON.stringify({
      type: "error",
      error: {
        type: "MissingSessionID",
        message: `Request is missing ${header} and cannot be routed efficiently.`,
      },
    })

  const OK = () =>
    new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })

  const memorySettings = (initial: Record<string, unknown> = {}) => {
    const rows: Record<string, unknown> = { ...initial }
    return {
      rows,
      all: () => Effect.succeed(rows),
      set: (key: string, value: unknown) => {
        rows[key] = value
        return Effect.void
      },
    }
  }

  const runAffinity = async (responses: Response[], stored?: Record<string, unknown>) => {
    const sent: Headers[] = []
    const client = HttpClient.make((request) => {
      sent.push(new Headers(request.headers))
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, responses[Math.min(sent.length - 1, responses.length - 1)]!),
      )
    })
    const settings = memorySettings(stored)
    const result = await Effect.runPromise(
      probeCompletionWithAffinity(client, {
        baseURL: "http://gateway.test/v1",
        modelID: "served-id",
        wire: "openai-chat",
        headers: { authorization: "Bearer key" },
        settings,
        timeoutMs: 1000,
      }),
    )
    return { result, sent, settings }
  }

  test("learns the named header from a MissingSessionID 400 and retries it once", async () => {
    const { result, sent, settings } = await runAffinity([
      new Response(MISSING("x-acme-session"), { status: 400 }),
      OK(),
    ])
    expect(result.attempts).toBe(2)
    expect(result.probe.kind).toBe("ok")
    expect(result.header).toBe("x-acme-session")
    expect(sent[0]?.get("x-acme-session")).toBeNull()
    expect(sent[1]?.get("x-acme-session")).toBe(ProviderSession.SESSIONLESS_ID)
    expect(sent[1]?.get("user-agent")).toMatch(/^novaclaw\//)
    expect(settings.rows["provider_session_affinity"]).toEqual({ "http://gateway.test/v1": "x-acme-session" })
  })

  test("an endpoint already learned sends the header on the first request and needs no retry", async () => {
    const { result, sent } = await runAffinity([OK()], {
      provider_session_affinity: { "http://gateway.test/v1": "x-acme-session" },
    })
    expect(result.attempts).toBe(1)
    expect(result.probe.kind).toBe("ok")
    expect(sent[0]?.get("x-acme-session")).toBe(ProviderSession.SESSIONLESS_ID)
  })

  test("a refusal that is not the session gate is reported, not retried", async () => {
    const { result, sent } = await runAffinity([new Response('unknown field "repetition_penalty"', { status: 400 })])
    expect(result.attempts).toBe(1)
    expect(result.probe).toMatchObject({ kind: "failed", status: "error" })
    expect(sent).toHaveLength(1)
  })

  test("a second MissingSessionID after the named header is reported, not retried again", async () => {
    const { result, sent } = await runAffinity([
      new Response(MISSING("x-acme-session"), { status: 400 }),
      new Response(MISSING("x-acme-session"), { status: 400 }),
    ])
    expect(result.attempts).toBe(2)
    expect(result.probe).toMatchObject({ kind: "failed", status: "error" })
    expect(sent).toHaveLength(2)
  })
})

describe("provider completion probe — learning the model's wire", () => {
  afterEach(() => ProviderSession.clearAffinity())

  const settings = { all: () => Effect.succeed({}), set: () => Effect.void }
  const ok = (url: string) =>
    new Response(
      JSON.stringify(
        url.includes("/responses")
          ? { output: [{ type: "message", content: [{ type: "output_text", text: "OK" }] }] }
          : { choices: [{ message: { content: "OK" } }] },
      ),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  const unavailable = () =>
    new Response(
      JSON.stringify({ error: { type: "server_error", message: "Upstream request failed: Endpoint is unavailable." } }),
      { status: 503, headers: { "content-type": "application/json" } },
    )

  const runLearning = async (respond: (url: string) => Response, learn = true) => {
    const seen: string[] = []
    const client = HttpClient.make((request) => {
      seen.push(request.url)
      return Effect.succeed(HttpClientResponse.fromWeb(request, respond(request.url)))
    })
    const result = await Effect.runPromise(
      probeCompletionLearningWire(client, {
        baseURL: "http://gateway.test/v1",
        modelID: "muse",
        wire: "openai-chat",
        headers: {},
        settings,
        timeoutMs: 1000,
        learn,
      }),
    )
    return { result, seen }
  }

  test("🔴 a refused configured wire finds the wire the model actually serves, and names it", async () => {
    const { result, seen } = await runLearning((url) => (url.includes("/responses") ? ok(url) : unavailable()))
    expect(result.probe.kind).toBe("ok")
    expect(result.wire).toBe("openai-responses")
    expect(result.learned).toBe("@ai-sdk/openai")
    expect(seen).toEqual(["http://gateway.test/v1/chat/completions", "http://gateway.test/v1/responses"])
  })

  test("a working configured wire is not second-guessed: one request, no learning", async () => {
    const { result, seen } = await runLearning((url) => (url.includes("/chat/completions") ? ok(url) : unavailable()))
    expect(result.probe.kind).toBe("ok")
    expect(result.wire).toBe("openai-chat")
    expect(result.learned).toBeUndefined()
    expect(seen).toEqual(["http://gateway.test/v1/chat/completions"])
  })

  test("auth is not a wire problem: no other wire is tried", async () => {
    const { result, seen } = await runLearning(() => new Response("denied", { status: 401 }))
    expect(result.probe).toMatchObject({ kind: "failed", status: "auth" })
    expect(seen).toEqual(["http://gateway.test/v1/chat/completions"])
  })

  test("an UNSAVED endpoint never learns: `learn: false` tries only the configured wire", async () => {
    const { result, seen } = await runLearning((url) => (url.includes("/responses") ? ok(url) : unavailable()), false)
    expect(result.probe.kind).toBe("failed")
    expect(seen).toEqual(["http://gateway.test/v1/chat/completions"])
  })

  test("every wire refused reports the configured wire's failure, bounded at three requests", async () => {
    const { result, seen } = await runLearning(() => unavailable())
    expect(result.probe).toMatchObject({ kind: "failed", status: "error" })
    expect(result.wire).toBe("openai-chat")
    expect(seen).toHaveLength(3)
  })
})

describe("provider reasoning-effort probe", () => {
  const REFUSED = JSON.stringify({
    model: "muse",
    error: {
      param: "reasoning.effort",
      type: "invalid_request_error",
      message:
        "Upstream request failed: [invalid_request_error] reasoning_effort 'none' is not supported for model 'muse'. Supported values: [minimal, low, medium, high, xhigh, max]",
    },
  })

  const run = async (wire: "openai-chat" | "openai-responses", response: Response) => {
    const seen: string[] = []
    const client = HttpClient.make((request) => {
      seen.push(request.url)
      return Effect.succeed(HttpClientResponse.fromWeb(request, response))
    })
    const floor = await Effect.runPromise(
      probeAcceptedReasoningEfforts(client, {
        baseURL: "http://gateway.test/v1",
        modelID: "muse",
        wire,
        headers: {},
        timeoutMs: 1000,
      }),
    )
    return { floor, seen }
  }

  test("learns the accepted set from the refusal on the wire the model is served on", async () => {
    const { floor, seen } = await run("openai-responses", new Response(REFUSED, { status: 400 }))
    expect(seen).toEqual(["http://gateway.test/v1/responses"])
    expect(floor?.[0]).toBe("minimal")
    expect(floor).not.toContain("none")
  })

  test("an endpoint that accepts 'none' teaches nothing", async () => {
    const { floor } = await run(
      "openai-responses",
      new Response(JSON.stringify({ output: [] }), { status: 200, headers: { "content-type": "application/json" } }),
    )
    expect(floor).toBeUndefined()
  })

  test("a refusal about something else teaches no accepted set", async () => {
    const { floor } = await run("openai-chat", new Response('unknown field "repetition_penalty"', { status: 400 }))
    expect(floor).toBeUndefined()
  })

  test("anthropic-messages has no effort parameter, so no request is made", async () => {
    const seen: string[] = []
    const client = HttpClient.make((request) => {
      seen.push(request.url)
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 400 })))
    })
    const floor = await Effect.runPromise(
      probeAcceptedReasoningEfforts(client, {
        baseURL: "http://gateway.test/v1",
        modelID: "muse",
        wire: "anthropic-messages",
        headers: {},
        timeoutMs: 1000,
      }),
    )
    expect(floor).toBeUndefined()
    expect(seen).toEqual([])
  })
})
