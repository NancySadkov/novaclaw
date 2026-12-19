export * as TrainMemory from "./memory"

import type { Example } from "../genome/conversation"

export const TOKENS_PER_CHAR = 0.3
export const BASE_GB = 18.5
export const GB_PER_1K_TOKENS = 1.2

export interface Budget {
  readonly gpuGb: number
  readonly baseGb: number
  readonly gbPer1k: number
  readonly maxTokens: number
}

export type Limit = "GPU_GB" | "MAX_TOKENS"

export interface Fit {
  readonly longest: number
  readonly needGb: number
  readonly gpuGb: number
  readonly maxTokens: number
  readonly fitTokens: number
  readonly limit: Limit
  readonly over: number
}

const positive = (raw: string | undefined, fallback?: number): number | undefined => {
  const value = Number(raw)
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(value) && value > 0 ? value : fallback
}

export const budgetOf = (values: Readonly<Record<string, string>>): Budget | undefined => {
  const gpuGb = positive(values["GPU_GB"])
  if (gpuGb === undefined) return undefined
  return {
    gpuGb,
    baseGb: positive(values["TRAIN_BASE_GB"], BASE_GB)!,
    gbPer1k: positive(values["TRAIN_GB_PER_1K"], GB_PER_1K_TOKENS)!,
    maxTokens: Math.floor(positive(values["MAX_TOKENS"], Number.POSITIVE_INFINITY)!),
  }
}

export const tokensOf = (example: Example): number => Math.ceil(JSON.stringify(example).length * TOKENS_PER_CHAR)

export const needGb = (tokens: number, budget: Budget): number => budget.baseGb + (budget.gbPer1k * tokens) / 1000

export const memoryTokens = (budget: Budget): number =>
  Math.max(0, Math.floor(((budget.gpuGb - budget.baseGb) / budget.gbPer1k) * 1000))

export const fitTokens = (budget: Budget): number => Math.min(budget.maxTokens, memoryTokens(budget))

export const limitOf = (budget: Budget): Limit => (memoryTokens(budget) < budget.maxTokens ? "GPU_GB" : "MAX_TOKENS")

export const shortenedBecause = (fit: Fit): string =>
  fit.limit === "GPU_GB"
    ? `to fit the ${fit.gpuGb} GB the GPU box gives training (GPU_GB)`
    : `to MAX_TOKENS (${fit.maxTokens}), the longest example the pipeline trains on`

export const fitOf = (examples: readonly Example[], budget: Budget): Fit => {
  const lengths = examples.map(tokensOf)
  const longest = lengths.reduce((most, length) => Math.max(most, length), 0)
  const fit = fitTokens(budget)
  return {
    longest,
    needGb: Math.round(needGb(longest, budget) * 10) / 10,
    gpuGb: budget.gpuGb,
    maxTokens: budget.maxTokens,
    fitTokens: fit,
    limit: limitOf(budget),
    over: lengths.filter((length) => length > fit).length,
  }
}
