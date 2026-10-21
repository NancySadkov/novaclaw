import { describe, expect, test } from "bun:test"
import {
  LLMError,
  QuotaExceededReason,
  RateLimitReason,
} from "./schema"
import {
  classify,
  contextLimitFrom,
  imageLimitFrom,
  isContextOverflow,
  isMediaLimit,
  isQuotaBody,
  isQuotaExceededFailure,
  isReasoningEffortUnsupported,
  promptTokensFrom,
  reasoningEffortFloorFrom,
} from "./provider-error"


const MEASURED = "At most 3 image(s) may be provided in one prompt. (parameter=image)"

describe("image-cap refusals", () => {
  test("reads the number out of the message we actually measured", () => {
    expect(imageLimitFrom(MEASURED)).toBe(3)
    expect(isMediaLimit(MEASURED)).toBe(true)
    expect(classify(MEASURED)).toBe("media-limit")
  })

  test("reads other phrasings, because the endpoint is not ours to standardise", () => {
    expect(imageLimitFrom("At most 10 images may be provided in one prompt")).toBe(10)
    expect(imageLimitFrom("Too many images in request; maximum of 8 allowed")).toBe(8)
    expect(imageLimitFrom("image count of 12 exceeds the maximum of 5")).toBe(5)
  })

  test("a cap with no number reads as 0, which is still actionable", () => {
    expect(imageLimitFrom("Too many images in this request")).toBe(0)
    expect(imageLimitFrom("image limit exceeded")).toBe(0)
  })

  test("ordinary text is NOT a cap — the third state stays distinguishable from zero", () => {
    expect(imageLimitFrom("Internal server error")).toBeUndefined()
    expect(imageLimitFrom("invalid api key")).toBeUndefined()
    expect(imageLimitFrom("generated an image successfully")).toBeUndefined()
    expect(imageLimitFrom("imagery processing complete")).toBeUndefined()
  })
})

describe("classify — one place, so three protocol sites cannot drift", () => {
  test("a context overflow still classifies as one", () => {
    expect(classify("This model's maximum context length is 8192 tokens")).toBe("context-overflow")
    expect(isContextOverflow("prompt is too long")).toBe(true)
  })

  test("unrelated failures classify as nothing", () => {
    expect(classify("502 Bad Gateway")).toBeUndefined()
  })

  test("a message that names BOTH is a media limit, because compaction cannot fix it", () => {
    expect(classify("At most 3 image(s) may be provided; prompt is too long")).toBe("media-limit")
  })
})

describe("reasoning-effort refusals", () => {
  const MEASURED =
    'Provider request failed with HTTP 400: {"model":"muse-spark-1.3-contributor","error":{"param":"reasoning.effort","type":"invalid_request_error","message":"Upstream request failed: [invalid_request_error] reasoning_effort \'none\' is not supported for model \'muse-spark-1.3-contributor\'. Supported values: [minimal, low, medium, high, xhigh, max]"}}'

  test("reads the floor out of the message we actually measured", () => {
    expect(isReasoningEffortUnsupported(MEASURED)).toBe(true)
    expect(reasoningEffortFloorFrom(MEASURED)).toBe("minimal")
    expect(classify(MEASURED)).toBe("reasoning-effort")
  })

  test("🔴 the MANDATORY shape: no param named, no refusal verb — and it reached the operator", () => {
    const MANDATORY =
      'Provider request failed with HTTP 400: {"error":{"type":"server_error","message":"Upstream request failed: [400] Reasoning is mandatory for this endpoint and cannot be disabled."}}'
    expect(isReasoningEffortUnsupported(MANDATORY)).toBe(true)
    expect(classify(MANDATORY)).toBe("reasoning-effort")
    expect(reasoningEffortFloorFrom(MANDATORY)).toBe("minimal")
  })

  test("⚠️ the subject is required: something ELSE being required is not this", () => {
    expect(
      classify('Provider request failed with HTTP 400: {"error":{"message":"a tool call is required"}}'),
    ).toBeUndefined()
  })

  test("reads the other phrasings, because the endpoint is not ours to standardise", () => {
    expect(
      reasoningEffortFloorFrom(
        "param reasoning.effort: Unsupported value: 'none' is not supported. Supported values are: 'low', 'medium', 'high'.",
      ),
    ).toBe("low")
    expect(reasoningEffortFloorFrom("reasoning_effort: 'none' is not supported here")).toBe("minimal")
  })

  test("a refusal is not a floor when nothing names the parameter", () => {
    expect(isReasoningEffortUnsupported("502 Bad Gateway")).toBe(false)
    expect(reasoningEffortFloorFrom("502 Bad Gateway")).toBeUndefined()
    expect(classify("502 Bad Gateway")).toBeUndefined()
  })

  test("naming the parameter without refusing it is not a refusal", () => {
    expect(isReasoningEffortUnsupported("reasoning_effort was accepted")).toBe(false)
    expect(reasoningEffortFloorFrom("reasoning_effort was accepted")).toBeUndefined()
  })
})

describe("quota bodies — a throttled account is endpoint health, not a malformed request", () => {
  test("names the account states a gateway actually sends", () => {
    expect(isQuotaBody("Go usage limit exceeded.")).toBe(true)
    expect(isQuotaBody("insufficient_quota")).toBe(true)
    expect(isQuotaBody("Quota exceeded for this month")).toBe(true)
    expect(isQuotaBody("insufficient credits: balance 0")).toBe(true)
  })

  test("refuses the neighbours — a bare limit or a window is not an account", () => {
    expect(isQuotaBody("image limit exceeded")).toBe(false)
    expect(isQuotaBody("This model's maximum context length is 8192 tokens")).toBe(false)
    expect(isQuotaBody("502 Bad Gateway")).toBe(false)
    expect(isQuotaBody("invalid api key")).toBe(false)
  })

  test("a quota refusal reads as a quota failure from every channel that carries it", () => {
    const thrown = new LLMError({
      module: "test",
      method: "stream",
      reason: new QuotaExceededReason({ message: "Go usage limit exceeded." }),
    })
    expect(isQuotaExceededFailure(thrown)).toBe(true)
    expect(isQuotaExceededFailure("Go usage limit exceeded.")).toBe(true)
    const rateLimited = new LLMError({
      module: "test",
      method: "stream",
      reason: new RateLimitReason({ message: "slow down" }),
    })
    expect(isQuotaExceededFailure(rateLimited)).toBe(false)
    expect(isQuotaExceededFailure(undefined)).toBe(false)
  })
})
describe("the prompt count in a context-overflow body", () => {
  const MEASURED =
    'Provider request failed with HTTP 400: {"error":{"message":"This model\'s maximum context length is 262144 tokens. However, you requested 16384 output tokens and your prompt contains at least 245761 input tokens, for a total of at least 262145 tokens. Please reduce the length of the input prompt or the number of requested output tokens. (parameter=input_tokens, value=245761)","type":"BadRequestError","param":"input_tokens","code":400}}'

  test("reads both numbers out of the message we actually measured", () => {
    expect(promptTokensFrom(MEASURED)).toBe(245_761)
    expect(contextLimitFrom(MEASURED)).toBe(262_144)
    expect(classify(MEASURED)).toBe("context-overflow")
  })

  test("reads the other phrasings, because the endpoint is not ours to standardise", () => {
    expect(promptTokensFrom("This model's maximum prompt length is 4096 tokens")).toBeUndefined()
    expect(promptTokensFrom("prompt contains at least 90000 input tokens")).toBe(90_000)
    expect(promptTokensFrom("your input is too long: 123456 input tokens")).toBe(123_456)
    expect(contextLimitFrom("context length is only 8192 tokens")).toBe(8_192)
    expect(contextLimitFrom("input exceeds the limit of 131072")).toBe(131_072)
  })

  test("a body with no count reads as no measurement", () => {
    expect(promptTokensFrom("prompt is too long")).toBeUndefined()
    expect(promptTokensFrom("502 Bad Gateway")).toBeUndefined()
    expect(contextLimitFrom("prompt is too long")).toBeUndefined()
  })

  test("a healthy reply that merely mentions input tokens is not a measurement", () => {
    expect(classify("the response used 1200 input tokens")).toBeUndefined()
  })
})
