export * as TokenScores from "./token-scores"

import type { ProviderMetadata } from "../../schema"

export type GeneShare = readonly [gene: string, fp8: number]

export interface Scores {
  readonly token: ReadonlyArray<string>
  readonly logprob: ReadonlyArray<number>
  readonly genes?: ReadonlyArray<ReadonlyArray<GeneShare>>
}

export const KEY = "tokenScores"
export const CONTEXT_KEY = "contextTokenScores"

const fp8 = (value: number): number => Math.max(0, Math.min(255, Math.round(value)))

export const of = (
  entries: ReadonlyArray<{
    readonly token: string
    readonly logprob: number
    readonly genes?: ReadonlyArray<readonly [string, number]> | null | undefined
  }>,
): Scores | undefined => {
  if (entries.length === 0) return undefined
  const withGenes = entries.some((entry) => entry.genes !== undefined && entry.genes !== null)
  return {
    token: entries.map((entry) => entry.token),
    logprob: entries.map((entry) => (Number.isFinite(entry.logprob) ? entry.logprob : -9999)),
    ...(withGenes
      ? { genes: entries.map((entry) => (entry.genes ?? []).map(([gene, share]) => [gene, fp8(share)] as const)) }
      : {}),
  }
}

export const joined = (left: Scores | undefined, right: Scores): Scores => {
  if (left === undefined) return right
  const genes = left.genes !== undefined || right.genes !== undefined
  return {
    token: [...left.token, ...right.token],
    logprob: [...left.logprob, ...right.logprob],
    ...(genes
      ? { genes: [...(left.genes ?? left.token.map(() => [])), ...(right.genes ?? right.token.map(() => []))] }
      : {}),
  }
}

export const metadata = (scores: Scores): ProviderMetadata => ({ openai: { [KEY]: scores } })

const isScores = (value: unknown): value is Scores => {
  if (value === null || typeof value !== "object") return false
  const candidate = value as { readonly token?: unknown; readonly logprob?: unknown; readonly genes?: unknown }
  return (
    Array.isArray(candidate.token) &&
    Array.isArray(candidate.logprob) &&
    candidate.token.length === candidate.logprob.length &&
    (candidate.genes === undefined || (Array.isArray(candidate.genes) && candidate.genes.length === candidate.token.length))
  )
}

export const read = (providerMetadata: ProviderMetadata | undefined): Scores | undefined => {
  const value = providerMetadata?.["openai"]?.[KEY]
  return isScores(value) ? value : undefined
}

export const ofContext = (
  sent: { readonly token: ReadonlyArray<string>; readonly logprob: ReadonlyArray<number> } | null | undefined,
): Scores | undefined => {
  if (sent === undefined || sent === null) return undefined
  const length = Math.min(sent.token.length, sent.logprob.length)
  return of(sent.token.slice(0, length).map((token, index) => ({ token, logprob: sent.logprob[index]! })))
}

export const readContext = (providerMetadata: ProviderMetadata | undefined): Scores | undefined => {
  const value = providerMetadata?.["openai"]?.[CONTEXT_KEY]
  return isScores(value) ? value : undefined
}
