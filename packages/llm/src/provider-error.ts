import { Schema } from "effect"
import { LLMError, ProviderErrorEvent, ReasoningEfforts, type ReasoningEffort } from "./schema"

const patterns = [
  /prompt is too long/i,
  /input is too long for requested model/i,
  /exceeds the context window/i,
  /input token count.*exceeds the maximum/i,
  /maximum prompt length is \d+/i,
  /reduce the length of the messages/i,
  /maximum context length is \d+ tokens/i,
  /exceeds the limit of \d+/i,
  /exceeds the available context size/i,
  /greater than the context length/i,
  /context window exceeds limit/i,
  /exceeded model token limit/i,
  /context[_ ]length[_ ]exceeded/i,
  /request entity too large/i,
  /context length is only \d+ tokens/i,
  /input length.*exceeds.*context length/i,
  /prompt too long; exceeded (?:max )?context length/i,
  /too large for model with \d+ maximum context length/i,
  /model_context_window_exceeded/i,
]

export const isContextOverflow = (message: string) =>
  patterns.some((pattern) => pattern.test(message)) || /^4(00|13)\s*(status code)?\s*\(no body\)/i.test(message)

const IMAGE_LIMIT_PATTERNS = [
  /at most (\d+) image\(?s?\)? may be provided/i,
  /at most (\d+) image/i,
  /too many images.*?maximum (?:of )?(\d+)/i,
  /image count (?:of )?\d+ exceeds (?:the )?(?:maximum|limit) (?:of )?(\d+)/i,
  /number of images.*?exceeds.*?(\d+)/i,
]
export const imageLimitFrom = (message: string): number | undefined => {
  for (const pattern of IMAGE_LIMIT_PATTERNS) {
    const match = pattern.exec(message)
    if (match) {
      const value = Number(match[1])
      return Number.isFinite(value) && value >= 0 ? value : 0
    }
  }
  if (/\bimages?\b/i.test(message) && /(too many|limit|at most|exceed)/i.test(message)) return 0
  return undefined
}

export const isMediaLimit = (message: string) => imageLimitFrom(message) !== undefined

const PROMPT_TOKENS_PATTERNS = [
  /parameter=input_tokens,\s*value=(\d+)/i,
  /contains at least (\d+) input tokens/i,
  /prompt contains at least (\d+)/i,
  /(?:prompt|input)[^.\n]{0,40}?(\d+) input tokens/i,
]
export const promptTokensFrom = (message: string): number | undefined => {
  for (const pattern of PROMPT_TOKENS_PATTERNS) {
    const match = pattern.exec(message)
    if (match === null) continue
    const value = Number(match[1])
    if (Number.isSafeInteger(value) && value > 0) return value
  }
  return undefined
}

const CONTEXT_LIMIT_PATTERNS = [
  /maximum context length is (\d+) tokens/i,
  /context length is only (\d+) tokens/i,
  /exceeds the limit of (\d+)/i,
  /maximum prompt length is (\d+)/i,
]
export const contextLimitFrom = (message: string): number | undefined => {
  for (const pattern of CONTEXT_LIMIT_PATTERNS) {
    const match = pattern.exec(message)
    if (match === null) continue
    const value = Number(match[1])
    if (Number.isSafeInteger(value) && value > 0) return value
  }
  return undefined
}

const MODEL_MISSING =
  /\bmodel\b[^\n]{0,80}?\b(?:does not exist|not found|unknown|is not available)\b|\bno such model\b/i

export const isModelMissing = (message: string): boolean => MODEL_MISSING.test(message)

const QUOTA_BODY =
  /quota|usage[-_\s]?limit|insufficient[-_\s]?(credit|balance)|exceed[^a-z]{0,20}(credit|balance)/i

export const isQuotaBody = (message: string): boolean => QUOTA_BODY.test(message)

const REASONING_EFFORT_PARAM = /reasoning[_ .]?effort/i
const REASONING_EFFORT_REFUSAL =
  /not (?:yet )?supported|unsupported|does not support|not valid|invalid|unrecognized|unexpected|not allowed/i

const MANDATORY_REASONING_SUBJECT = /\b(?:reasoning|thinking)\b/i
const MANDATORY_REASONING_FORCED =
  /mandator|required|cannot be disabled|can't be disabled|may not be disabled|must be enabled/i

export const isReasoningEffortUnsupported = (message: string): boolean =>
  (REASONING_EFFORT_PARAM.test(message) && REASONING_EFFORT_REFUSAL.test(message)) ||
  (MANDATORY_REASONING_SUBJECT.test(message) && MANDATORY_REASONING_FORCED.test(message))

const LISTED_NOUN = String.raw`(?:supported|allowed|valid|accepted)\s+(?:values?|types?|options?|levels?|efforts?)`

const ALLOWED_LISTS: readonly RegExp[] = [
  new RegExp(String.raw`\b${LISTED_NOUN}\s*(?:are)?\s*:?\s*\[([^\]]+)\]`, "i"),
  new RegExp(
    String.raw`\b(?:only supports?|only accepts?|${LISTED_NOUN}\s*(?:are|include)?\s*:?|must be one of|expected one of)\s*(.+)$`,
    "i",
  ),
]

export const effortRank = (effort: ReasoningEffort): number => (ReasoningEfforts as readonly string[]).indexOf(effort)

const isEffort = (token: string): token is ReasoningEffort => (ReasoningEfforts as readonly string[]).includes(token)

export const acceptedReasoningEffortsFrom = (
  message: string,
  refused?: ReasoningEffort,
): readonly ReasoningEffort[] | undefined => {
  if (!isReasoningEffortUnsupported(message)) return undefined
  for (const pattern of ALLOWED_LISTS) {
    const listed = pattern.exec(message)?.[1]
    if (listed === undefined) continue
    const allowed = new Set((listed.match(/[a-z]+/gi) ?? []).map((token) => token.toLowerCase()).filter(isEffort))
    if (allowed.size === 0) continue
    if (refused !== "none") allowed.add("none")
    return ReasoningEfforts.filter((effort) => allowed.has(effort))
  }
  return ReasoningEfforts.filter((effort) => effort !== "none")
}

export const mediaLimitFailure = (failure: unknown): number | undefined => {
  const classified =
    failure instanceof LLMError
      ? failure.reason._tag === "InvalidRequest" && failure.reason.classification === "media-limit"
        ? failure.reason.message
        : undefined
      : Schema.is(ProviderErrorEvent)(failure) && failure.classification === "media-limit"
        ? failure.message
        : undefined
  return classified === undefined ? undefined : (imageLimitFrom(classified) ?? 0)
}

export const isContextOverflowFailure = (failure: unknown) =>
  failure instanceof LLMError
    ? failure.reason._tag === "InvalidRequest" && failure.reason.classification === "context-overflow"
    : Schema.is(ProviderErrorEvent)(failure) && failure.classification === "context-overflow"

export const isQuotaExceededFailure = (failure: unknown): boolean => {
  if (failure instanceof LLMError) return failure.reason._tag === "QuotaExceeded"
  if (Schema.is(ProviderErrorEvent)(failure)) return isQuotaBody(failure.message)
  if (typeof failure === "string") return isQuotaBody(failure)
  return false
}

export const classify = (message: string): "context-overflow" | "media-limit" | "reasoning-effort" | undefined =>
  isMediaLimit(message)
    ? "media-limit"
    : isReasoningEffortUnsupported(message)
      ? "reasoning-effort"
      : isContextOverflow(message)
        ? "context-overflow"
        : undefined
