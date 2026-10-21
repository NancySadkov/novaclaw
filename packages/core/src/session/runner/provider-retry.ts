
import { LLMError } from "@novaclaw/llm"

export const DEFAULT_PROVIDER_ATTEMPTS = 2

export function maxAttempts(): number {
  return DEFAULT_PROVIDER_ATTEMPTS
}

export const MAX_RETRY_DELAY_MS = 10 * 60_000

const BASE_RETRY_DELAY_MS = 2_000

export function isTransientProviderFailure(error: unknown): error is LLMError {
  if (!(error instanceof LLMError)) return false
  if (error.reason._tag === "Transport") {
    if ((error.reason as { kind?: string }).kind === "InvalidUrlError") return false
    if ((error.reason as { kind?: string }).kind === "Stalled") return false
    return true
  }
  return error.retryable
}

export function isRetryableBeforeOutput(error: unknown): error is LLMError {
  return (
    isTransientProviderFailure(error) || (error instanceof LLMError && error.reason._tag === "InvalidProviderOutput")
  )
}

export function canRecoverOnAnotherRoute(error: LLMError | undefined): boolean {
  return error?.reason._tag !== "OfflineBlocked" && error?.reason._tag !== "NoRoute"
}

export function isBrokenResponse(error: unknown): error is LLMError {
  return error instanceof LLMError && error.reason._tag === "InvalidProviderOutput"
}

export function retryDelayMs(attempt: number, retryAfterMs?: number): number {
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0)
    return Math.min(retryAfterMs, MAX_RETRY_DELAY_MS)
  return Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * 2 ** Math.min(30, Math.max(0, Math.floor(attempt) - 1)))
}

export function statusMessage(error: LLMError): string {
  if (error.reason._tag === "RateLimit") return "The model provider asked NovaClaw to wait — retrying…"
  if (error.reason._tag === "ProviderInternal") return "The model server had a temporary problem — retrying…"
  if (error.reason._tag === "InvalidProviderOutput") return "The model sent an incomplete reply — reconnecting safely…"
  return "Connection to the model server was lost — retrying…"
}

export function statusCode(error: LLMError): number | undefined {
  if ("status" in error.reason && typeof error.reason.status === "number") return error.reason.status
  return "http" in error.reason ? error.reason.http?.response?.status : undefined
}


export * as ProviderRetry from "./provider-retry"
