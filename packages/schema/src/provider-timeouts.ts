export * as ProviderTimeouts from "./provider-timeouts"

export const PREFILL_TIMEOUT_MS = 180_000

export const COLD_PREFILL_TOKENS_PER_SECOND = 300

export const REQUEST_BODY_CHARS_PER_TOKEN = 3

export const coldPrefillBound = (baseMs: number, promptTokens: number): number =>
  baseMs <= 0 || !Number.isFinite(promptTokens) || promptTokens <= 0
    ? baseMs
    : Math.max(baseMs, Math.ceil((promptTokens / COLD_PREFILL_TOKENS_PER_SECOND) * 1_000))

export const coldPrefillBoundForBody = (baseMs: number, bodyChars: number): number =>
  coldPrefillBound(baseMs, bodyChars / REQUEST_BODY_CHARS_PER_TOKEN)
