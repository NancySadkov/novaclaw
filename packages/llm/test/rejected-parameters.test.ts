import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import {
  EffortAcceptance,
  LLM,
  RejectedParameters,
  acceptedReasoningEffortsFrom,
  isReasoningEffortUnsupported,
  type ReasoningEffort,
} from "../src"
import { Auth, LLMClient } from "../src/route"
import * as OpenAICompatibleChat from "../src/protocols/openai-compatible-chat"
import { it } from "./lib/effect"
import { dynamicResponse } from "./lib/http"
import { sseEvents } from "./lib/sse"

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))

const REFUSAL =
  'Provider request failed with HTTP 400: {"error":{"param":"chat_template_kwargs","type":"invalid_request_error","message":"Upstream request failed: [unsupported_parameter] Unrecognized request argument supplied: chat_template_kwargs."}}'

const routed = (
  provider: string,
  compatibility?: {
    readonly rejectedParameters?: readonly string[]
    readonly reasoningEfforts?: readonly ReasoningEffort[]
  },
) =>
  OpenAICompatibleChat.route
    .with({ provider, endpoint: { baseURL: "https://hosted.test/v1/" }, auth: Auth.bearer("k") })
    .model({ id: "longcat", ...(compatibility === undefined ? {} : { compatibility }) })

const noThinking = (model: ReturnType<typeof routed>) =>
  LLM.request({
    model,
    prompt: "hi",
    http: { body: { chat_template_kwargs: { enable_thinking: false }, min_p: 0.05 } },
  })

const answered = sseEvents(
  { id: "c", choices: [{ delta: { role: "assistant", content: "ok" }, finish_reason: null }], usage: null },
  { id: "c", choices: [{ delta: {}, finish_reason: "stop" }], usage: null },
)

afterEach(() => {
  RejectedParameters.clear()
  EffortAcceptance.clear()
})

describe("naming the parameter a provider refused", () => {
  test("the hosted-endpoint refusal of the vLLM template switch is read by name", () => {
    expect(RejectedParameters.detect(REFUSAL)).toEqual(["chattemplatekwargs"])
  })

  test("a refused VALUE of reasoning effort is left to effort acceptance, not stripped", () => {
    const value =
      'Provider request failed with HTTP 400: {"error":{"param":"reasoning.effort","message":"reasoning_effort \'none\' is not supported for model x. Supported values: [minimal, low, medium]"}}'
    expect(RejectedParameters.detect(value)).toEqual([])
  })

  test("the prompt itself is never named, however the provider words it", () => {
    expect(RejectedParameters.detect('{"error":{"param":"messages","message":"unsupported parameter messages"}}')).toEqual(
      [],
    )
  })

  test("an error that names no refusal names nothing", () => {
    expect(RejectedParameters.detect("Provider request failed with HTTP 500: upstream crashed")).toEqual([])
  })

  test("vLLM under speculative decoding names min_p and logit_bias before its refusal, and both are read", () => {
    expect(RejectedParameters.detect(SPECULATIVE_REFUSAL)).toEqual(["minp", "logitbias"])
  })

  test("a single field named before 'is not supported' is read", () => {
    expect(
      RejectedParameters.detect("trace_decode_token_ids is not supported with speculative decoding."),
    ).toEqual(["tracedecodetokenids"])
  })

  test("a plain word before 'is not supported' is prose, not a field, so tools are never stripped by it", () => {
    expect(RejectedParameters.detect("Calling tools is not supported by this model.")).toEqual([])
    expect(RejectedParameters.detect("The tools parameter is not supported by this model.")).toEqual(["tools"])
  })

  test("'not yet supported' is a refusal to every reader, the reasoning-effort one included", () => {
    expect(isReasoningEffortUnsupported("reasoning_effort is not yet supported with speculative decoding.")).toBe(true)
    expect(RejectedParameters.refuses("repetition_penalty is not yet supported here", "repetition_penalty")).toBe(true)
  })
})

const SPECULATIVE_REFUSAL =
  '{"error":{"message":"The min_p and logit_bias sampling parameters are not yet supported with speculative decoding.","type":"BadRequestError","param":null,"code":400}}'

describe("what the wire carries once a model has refused a parameter", () => {
  it.effect("a declared refusal is dropped from the body whatever stage put it there", () =>
    Effect.gen(function* () {
      const prepared = yield* LLMClient.prepare(noThinking(routed("hosted", { rejectedParameters: ["chat_template_kwargs"] })))
      const sent = decodeJson(prepared.bodyText!) as Record<string, unknown>
      expect(sent.chat_template_kwargs).toBeUndefined()
      expect(sent.min_p).toBe(0.05)
      expect(sent.model).toBe("longcat")
    }),
  )

  it.effect("a refusal learned in this process applies to the next request to the same model only", () =>
    Effect.gen(function* () {
      RejectedParameters.learn({ provider: "hosted", id: "longcat" }, ["chat_template_kwargs"])
      const same = decodeJson((yield* LLMClient.prepare(noThinking(routed("hosted")))).bodyText!) as Record<string, unknown>
      const other = decodeJson((yield* LLMClient.prepare(noThinking(routed("local-vllm")))).bodyText!) as Record<
        string,
        unknown
      >
      expect(same.chat_template_kwargs).toBeUndefined()
      expect(other.chat_template_kwargs).toEqual({ enable_thinking: false })
    }),
  )

  test("essential fields survive even a mistaken refusal", () => {
    const stripped = RejectedParameters.strip({ model: "m", messages: [], top_k: 5 }, new Set(["model", "messages", "topk"]))
    expect(stripped.body).toEqual({ model: "m", messages: [] })
    expect(stripped.removed).toEqual(["top_k"])
  })
})

describe("a provider's refusal is adapted to inside the same call", () => {
  it.effect("the client drops the refused parameter, retries once, and reports what it learned", () =>
    Effect.gen(function* () {
      const bodies: Record<string, unknown>[] = []
      const heard: string[] = []
      const stop = RejectedParameters.onLearned((model, names) => heard.push(`${model.provider}/${model.id}:${names}`))
      const response = yield* LLMClient.generate(noThinking(routed("hosted"))).pipe(
        Effect.provide(
          dynamicResponse((input) =>
            Effect.sync(() => {
              const body = decodeJson(input.text) as Record<string, unknown>
              bodies.push(body)
              return "chat_template_kwargs" in body
                ? input.respond(REFUSAL.slice(REFUSAL.indexOf("{")), { status: 400 })
                : input.respond(answered, { headers: { "content-type": "text/event-stream" } })
            }),
          ),
        ),
        Effect.ensuring(Effect.sync(stop)),
      )
      expect(response.text).toBe("ok")
      expect(bodies).toHaveLength(2)
      expect(bodies[1]!.chat_template_kwargs).toBeUndefined()
      expect(bodies[1]!.min_p).toBe(0.05)
      expect(heard).toEqual(["hosted/longcat:chattemplatekwargs"])
    }),
  )

  it.effect("a vLLM speculative-decoding refusal of min_p drops min_p, keeps everything else, and answers", () =>
    Effect.gen(function* () {
      const bodies: Record<string, unknown>[] = []
      const response = yield* LLMClient.generate(noThinking(routed("spark"))).pipe(
        Effect.provide(
          dynamicResponse((input) =>
            Effect.sync(() => {
              const body = decodeJson(input.text) as Record<string, unknown>
              bodies.push(body)
              return "min_p" in body
                ? input.respond(SPECULATIVE_REFUSAL, { status: 400 })
                : input.respond(answered, { headers: { "content-type": "text/event-stream" } })
            }),
          ),
        ),
      )
      expect(response.text).toBe("ok")
      expect(bodies).toHaveLength(2)
      expect(bodies[1]!.min_p).toBeUndefined()
      expect(bodies[1]!.chat_template_kwargs).toEqual({ enable_thinking: false })
      expect([...RejectedParameters.rejectedFor({ provider: "spark", id: "longcat" })]).toEqual(["minp"])
    }),
  )

  it.effect("an error that refuses nothing it sent is surfaced unchanged, with no retry", () =>
    Effect.gen(function* () {
      let calls = 0
      const failure = yield* LLMClient.generate(noThinking(routed("hosted"))).pipe(
        Effect.provide(
          dynamicResponse((input) =>
            Effect.sync(() => {
              calls++
              return input.respond('{"error":{"param":"top_k","message":"unsupported parameter top_k"}}', {
                status: 400,
              })
            }),
          ),
        ),
        Effect.flip,
      )
      expect(calls).toBe(1)
      expect(failure.message).toContain("top_k")
    }),
  )
})

const ONLY_MAX =
  `Provider request failed with HTTP 400: {"error":{"param":"reasoning_effort","type":"invalid_request_error","message":"Upstream request failed: [unsupported_value] Unsupported value: 'reasoning_effort' only supports 'max'."}}`

const noReasoning = (model: ReturnType<typeof routed>) =>
  LLM.request({ model, prompt: "hi", providerOptions: { openai: { reasoningEffort: "none" } } })

const effortOf = (model: ReturnType<typeof routed>, reasoningEffort: ReasoningEffort) =>
  LLM.request({ model, prompt: "hi", providerOptions: { openai: { reasoningEffort } } })

const TEMPLATE_REFUSAL =
  '{"error":{"message":"Unexpected reasoning effort high. Supported types are xhigh (default), medium, and low.","type":"BadRequestError","param":null,"code":400}}'

describe("the reasoning efforts a model accepts", () => {
  test("'only supports max' means the set is max alone, not a guess", () => {
    expect(acceptedReasoningEffortsFrom(ONLY_MAX, "none")).toEqual(["max"])
  })

  test("a list is read in rank order, whatever order it is written in", () => {
    expect(
      acceptedReasoningEffortsFrom("reasoning_effort 'none' is not supported. Supported values: [high, low, medium]", "none"),
    ).toEqual(["low", "medium", "high"])
  })

  test("a refused effort goes to the nearest accepted one, preferring the higher", () => {
    const model = { provider: "hosted", id: "qwen", compatibility: { reasoningEfforts: ["none", "low", "medium", "xhigh"] as const } }
    expect(EffortAcceptance.fit(model, "high")).toBe("xhigh")
    expect(EffortAcceptance.fit(model, "minimal")).toBe("low")
    expect(EffortAcceptance.fit(model, "max")).toBe("xhigh")
    expect(EffortAcceptance.fit(model, "medium")).toBe("medium")
    expect(EffortAcceptance.fit(model, "none")).toBe("none")
  })

  test("knowledge only narrows, so the climb terminates; a set that contradicts all of it replaces it", () => {
    const model = { provider: "hosted", id: "cat" }
    expect(EffortAcceptance.learn(model, ["minimal", "low", "medium", "high", "xhigh", "max"])).toBe(true)
    expect(EffortAcceptance.learn(model, ["minimal", "low", "medium", "high", "xhigh", "max"])).toBe(false)
    expect(EffortAcceptance.learn(model, ["max"])).toBe(true)
    expect(EffortAcceptance.fit(model, "none")).toBe("max")
    expect(EffortAcceptance.learn(model, ["low"])).toBe(true)
    expect(EffortAcceptance.acceptedFor(model)).toEqual(["low"])
    expect(EffortAcceptance.fit({ provider: "hosted", id: "other" }, "none")).toBe("none")
  })
})

describe("a refused reasoning effort is refit inside the same call", () => {
  it.effect("a stale persisted set climbs to max on the provider's word, and the call succeeds", () =>
    Effect.gen(function* () {
      const sent: unknown[] = []
      const heard: string[] = []
      const stop = EffortAcceptance.onLearned((model, accepted) =>
        heard.push(`${model.provider}/${model.id}:${accepted.join(",")}`),
      )
      const stale: readonly ReasoningEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"]
      const response = yield* LLMClient.generate(noReasoning(routed("hosted", { reasoningEfforts: stale }))).pipe(
        Effect.provide(
          dynamicResponse((input) =>
            Effect.sync(() => {
              const effort = (decodeJson(input.text) as Record<string, unknown>).reasoning_effort
              sent.push(effort)
              return effort === "max"
                ? input.respond(answered, { headers: { "content-type": "text/event-stream" } })
                : input.respond(ONLY_MAX.slice(ONLY_MAX.indexOf("{")), { status: 400 })
            }),
          ),
        ),
        Effect.ensuring(Effect.sync(stop)),
      )
      expect(response.text).toBe("ok")
      expect(sent).toEqual(["minimal", "max"])
      expect(heard).toEqual(["hosted/longcat:max"])
    }),
  )

  it.effect("🔴 high refused by a template that takes xhigh, medium, low is resent as xhigh, and the call succeeds", () =>
    Effect.gen(function* () {
      const sent: unknown[] = []
      const heard: string[] = []
      const stop = EffortAcceptance.onLearned((model, accepted) =>
        heard.push(`${model.provider}/${model.id}:${accepted.join(",")}`),
      )
      const response = yield* LLMClient.generate(effortOf(routed("spark"), "high")).pipe(
        Effect.provide(
          dynamicResponse((input) =>
            Effect.sync(() => {
              const effort = (decodeJson(input.text) as Record<string, unknown>).reasoning_effort
              sent.push(effort)
              return effort === "high"
                ? input.respond(TEMPLATE_REFUSAL, { status: 400 })
                : input.respond(answered, { headers: { "content-type": "text/event-stream" } })
            }),
          ),
        ),
        Effect.ensuring(Effect.sync(stop)),
      )
      expect(response.text).toBe("ok")
      expect(sent).toEqual(["high", "xhigh"])
      expect(heard).toEqual(["spark/longcat:none,low,medium,xhigh"])
      const short = yield* LLMClient.generate(noReasoning(routed("spark"))).pipe(
        Effect.provide(
          dynamicResponse((input) =>
            Effect.sync(() => {
              sent.push((decodeJson(input.text) as Record<string, unknown>).reasoning_effort)
              return input.respond(answered, { headers: { "content-type": "text/event-stream" } })
            }),
          ),
        ),
      )
      expect(short.text).toBe("ok")
      expect(sent.at(-1)).toBe("none")
    }),
  )

  it.effect("a refusal whose accepted set already holds what was sent is surfaced, not retried", () =>
    Effect.gen(function* () {
      EffortAcceptance.learn({ provider: "hosted", id: "longcat" }, ["max"])
      let calls = 0
      yield* LLMClient.generate(noReasoning(routed("hosted"))).pipe(
        Effect.provide(
          dynamicResponse((input) =>
            Effect.sync(() => {
              calls++
              return input.respond(ONLY_MAX.slice(ONLY_MAX.indexOf("{")), { status: 400 })
            }),
          ),
        ),
        Effect.flip,
      )
      expect(calls).toBe(1)
    }),
  )
})
