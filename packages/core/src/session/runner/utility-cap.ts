export * as UtilityCap from "./utility-cap"

import type { FinishReason } from "@novaclaw/llm"
import { FinishRecovery } from "./finish-recovery"


export const MAX_RETRIES = 1

export const MAX_CAP = 4096

export interface Attempt {
  readonly finish: FinishReason | undefined
  readonly text: string
  readonly attempt: number
  readonly cap: number
}

export type Decision =
  | { readonly retry: false; readonly reason: "answered" | "not-truncated" | "budget-exhausted" | "capped" }
  | { readonly retry: true; readonly cap: number }

export const decide = (attempt: Attempt): Decision => {
  if (attempt.text.trim() !== "") return { retry: false, reason: "answered" }
  if (!FinishRecovery.isTruncated(attempt.finish)) return { retry: false, reason: "not-truncated" }
  if (attempt.attempt >= MAX_RETRIES) return { retry: false, reason: "budget-exhausted" }
  const next = attempt.cap * 2
  if (next > MAX_CAP) return { retry: false, reason: "capped" }
  return { retry: true, cap: next }
}

export type GiveUpCause = "budget-exhausted" | "not-a-budget-problem"

export const giveUpCause = (attempt: Attempt): GiveUpCause =>
  FinishRecovery.isTruncated(attempt.finish) ? "budget-exhausted" : "not-a-budget-problem"
