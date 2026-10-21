import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { EffortFloor, LLM, RejectedParameters, reasoningEffortFloorFrom } from "../src"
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
  compatibility?: { readonly rejectedParameters?: readonly string[]; readonly reasoningEffortFloor?: "minimal" },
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
  EffortFloor.clear()
})

describe("naming the parameter a provider refused", () => {
  test("the hosted-endpoint refusal of the vLLM template switch is read by name", () => {
    expect(RejectedParameters.detect(REFUSAL)).toEqual(["chattemplatekwargs"])
  })

  test("a refused VALUE of reasoning effort is left to the effort floor, not stripped", () => {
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
})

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

describe("the lowest reasoning effort a model accepts", () => {
  test("'only supports max' means the floor is max, not a guess", () => {
    expect(reasoningEffortFloorFrom(ONLY_MAX)).toBe("max")
  })

  test("a list yields its LOWEST effort, whatever order it is written in", () => {
    expect(
      reasoningEffortFloorFrom("reasoning_effort 'none' is not supported. Supported values: [high, low, medium]"),
    ).toBe("low")
  })

  test("a floor only ever rises, so a wrong guess can be corrected and the climb terminates", () => {
    const model = { provider: "hosted", id: "cat" }
    expect(EffortFloor.learn(model, "minimal")).toBe(true)
    expect(EffortFloor.learn(model, "minimal")).toBe(false)
    expect(EffortFloor.learn(model, "max")).toBe(true)
    expect(EffortFloor.learn(model, "low")).toBe(false)
    expect(EffortFloor.raise(model, "none")).toBe("max")
    expect(EffortFloor.raise({ provider: "hosted", id: "other" }, "none")).toBe("none")
  })
})

describe("a refused reasoning effort is raised inside the same call", () => {
  it.effect("a stale persisted floor of minimal climbs to max on the provider's word, and the call succeeds", () =>
    Effect.gen(function* () {
      const sent: unknown[] = []
      const heard: string[] = []
      const stop = EffortFloor.onLearned((model, floor) => heard.push(`${model.provider}/${model.id}:${floor}`))
      const response = yield* LLMClient.generate(noReasoning(routed("hosted", { reasoningEffortFloor: "minimal" }))).pipe(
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

  it.effect("a refusal that names no higher floor than what was sent is surfaced, not retried", () =>
    Effect.gen(function* () {
      EffortFloor.learn({ provider: "hosted", id: "longcat" }, "max")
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
