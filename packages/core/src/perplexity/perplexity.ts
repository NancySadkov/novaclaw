/*
 * Perplexity: how surprised the model is by the tokens of its own context.
 *
 * WHAT THE MODEL SERVER MUST PROVIDE
 *
 * Perplexity cannot be computed by NovaClaw; it is read from the model server, one number per token.
 *
 * 1. Required: the standard OpenAI chat field. NovaClaw adds to every chat-completions request of a
 *    colleague with Perplexity switched on:
 *        "logprobs": true, "top_logprobs": 0
 *    and reads, from every streamed chunk:
 *        choices[0].logprobs.content[] = { "token": "<text>", "logprob": <natural log of the token's probability> }
 *    One entry per generated token, thinking tokens included, in the chunk that carries the token's text.
 *    vLLM serves this unmodified (checked on 0.28.1rc1, with LoRA adapters and MTP speculation).
 *    A server that ignores or refuses the field makes Perplexity inert: the switch stays on, nothing is
 *    felt or recorded, and the user is told once on their next prompt (UNSUPPORTED_NOTICE).
 *
 * 2. Optional, and what a server mod is for: scores for the tokens the model READS (the user's words,
 *    tool results). Stock vLLM has `prompt_logprobs`, but it refuses it with streaming, switches the
 *    prefix cache off for the request and returns the whole prompt every time (measured 6 s per 10,000
 *    tokens). NovaClaw sends, with the fields above,
 *        "context_logprobs": true
 *    and a server modded for NovaClaw keeps reading its prefix cache and sends, before the first
 *    generated token, one chunk with "choices": [] and
 *        "context_logprobs": { "token": [...], "logprob": [...] }
 *    covering only the prompt tokens it had to compute for this request, which are the ones new since
 *    the previous request. The vLLM mod that does this ships with the training pipeline
 *    (src/train/pipelines/qwen3.8-27b-24gb/box/vllm_mod). A server that ignores the field sends no such
 *    chunk and nothing is lost: read tokens are simply not recorded.
 *    A server's cache is coarse (the Spark's vLLM reuses whole 2,400-token stretches, and only from
 *    the second time it sees them), so the same tokens come back scored on several requests.
 *    TokenTrace keeps a token once, by its position in the prompt, and starts over when the prompt
 *    gets shorter (a compaction or a cleared chat).
 *    Read tokens are stored (TokenTrace channel "read") but do not move the feeling yet: text a model
 *    reads is far less predictable than text it writes, so the two need separate thresholds, and those
 *    have to be set from measurements on a modded server.
 *
 * HOW THE REST OF NOVACLAW USES THIS MODULE
 *
 * Everything here is pure. TokenTrace stores the per-token scores; the runner hands the scores gathered
 * since the previous reasoning block to `sampleOf`, and passes what `sensation` returns to the Feelings
 * queue like any other felt line. Nothing else in Feelings knows what perplexity is.
 */
export * as Perplexity from "./perplexity"

import type { TokenScores } from "@novaclaw/llm"

export const SOURCE = "perplexity"
export const REQUEST_BODY = { logprobs: true, top_logprobs: 0, context_logprobs: true } as const
export const DEFAULT_THRESHOLD = 3
export const MIN_THRESHOLD = 1.05
export const MAX_THRESHOLD = 1000
export const HIGH_FACTOR = 3
export const MIN_SAMPLE_TOKENS = 8

export const GRADES = ["confident", "moderate", "high"] as const
export type Grade = (typeof GRADES)[number]

export interface Officer {
  readonly perplexity?: boolean | undefined
  readonly perplexityThreshold?: number | undefined
  readonly perplexitySelfAssess?: boolean | undefined
}

export interface Settings {
  readonly measured: boolean
  readonly threshold: number
  readonly selfAssess: boolean
}

export const thresholdOf = (raw: unknown): number =>
  typeof raw === "number" && Number.isFinite(raw) ? Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, raw)) : DEFAULT_THRESHOLD

export const settingsOf = (officer: Officer | undefined): Settings => ({
  measured: officer?.perplexity === true,
  threshold: thresholdOf(officer?.perplexityThreshold),
  selfAssess: officer?.perplexitySelfAssess === true,
})

export const on = (settings: Settings): boolean => settings.measured || settings.selfAssess

export interface Sample {
  readonly tokens: number
  readonly surprisal: number
}

export const EMPTY: Sample = { tokens: 0, surprisal: 0 }

export const sampleOf = (scores: ReadonlyArray<Pick<TokenScores.Scores, "logprob">>): Sample =>
  scores.reduce<Sample>(
    (sample, each) => ({
      tokens: sample.tokens + each.logprob.length,
      surprisal: sample.surprisal + each.logprob.reduce((sum, logprob) => sum - Math.max(logprob, -100), 0),
    }),
    EMPTY,
  )

export const merged = (left: Sample, right: Sample): Sample => ({
  tokens: left.tokens + right.tokens,
  surprisal: left.surprisal + right.surprisal,
})

export const perplexityOf = (sample: Sample): number | undefined =>
  sample.tokens === 0 ? undefined : Math.exp(sample.surprisal / sample.tokens)

export const gradeOf = (perplexity: number, threshold: number): Grade =>
  perplexity >= threshold * HIGH_FACTOR ? "high" : perplexity >= threshold ? "moderate" : "confident"

export const measuredGrade = (sample: Sample, settings: Settings): Grade | undefined => {
  if (sample.tokens < MIN_SAMPLE_TOKENS) return undefined
  return gradeOf(perplexityOf(sample)!, settings.threshold)
}

export const stronger = (left: Grade | undefined, right: Grade | undefined): Grade | undefined => {
  if (left === undefined) return right
  if (right === undefined) return left
  return GRADES.indexOf(left) >= GRADES.indexOf(right) ? left : right
}

export const FEELINGS: Record<Grade, string | undefined> = {
  confident: undefined,
  moderate: "I feel moderately perplexed.",
  high: "This feels highly perplexing.",
}

export const sensation = (grade: Grade | undefined): { readonly source: string; readonly text: string } | undefined => {
  const text = grade === undefined ? undefined : FEELINGS[grade]
  return text === undefined ? undefined : { source: SOURCE, text }
}

export const SELF_ASSESS_PROMPT =
  "Pause. How perplexed are you by everything above right now? Answer with one word only: confident, moderately or highly."

export const selfAssessedGrade = (answer: string): Grade | undefined => {
  const word = answer.toLowerCase().match(/\b(confident|moderately|moderate|highly|high)\b/)?.[1]
  if (word === undefined) return undefined
  if (word === "confident") return "confident"
  return word.startsWith("moderate") ? "moderate" : "high"
}

export const UNSUPPORTED_NOTICE = (modelName: string): string =>
  `⚠️ Perplexity is switched on for this colleague, but ${modelName} sent no per-token probabilities, so nothing is measured, felt or recorded. ` +
  "The setting stays on and starts working by itself on a model server that answers \"logprobs\": true (vLLM does)."

export interface ItemScore {
  readonly tokens: number
  readonly surprisal: number
  readonly perplexity: number
}

const rounded = (value: number): number => Math.round(value * 1000) / 1000

export const itemScore = (scores: Pick<TokenScores.Scores, "logprob"> | undefined): ItemScore | undefined => {
  if (scores === undefined) return undefined
  const sample = sampleOf([scores])
  const perplexity = perplexityOf(sample)
  return perplexity === undefined ? undefined : { tokens: sample.tokens, surprisal: rounded(sample.surprisal), perplexity: rounded(perplexity) }
}
