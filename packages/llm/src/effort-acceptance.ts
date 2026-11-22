export * as EffortAcceptance from "./effort-acceptance"

import { effortRank } from "./provider-error"
import type { ReasoningEffort } from "./schema"

type ModelKey = { readonly provider: string; readonly id: string }

type AcceptingModel = ModelKey & {
  readonly compatibility?: { readonly reasoningEfforts?: readonly ReasoningEffort[] }
}

const keyOf = (model: ModelKey) => `${model.provider}/${model.id}`

const learned = new Map<string, readonly ReasoningEffort[]>()

export type Listener = (model: ModelKey, accepted: readonly ReasoningEffort[]) => void

const listeners = new Set<Listener>()

export const onLearned = (listener: Listener): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const narrowed = (
  known: readonly ReasoningEffort[] | undefined,
  fresh: readonly ReasoningEffort[] | undefined,
): readonly ReasoningEffort[] | undefined => {
  if (known === undefined || known.length === 0) return fresh
  if (fresh === undefined || fresh.length === 0) return known
  const both = known.filter((effort) => fresh.includes(effort))
  return both.length > 0 ? both : fresh
}

export const acceptedFor = (model: AcceptingModel): readonly ReasoningEffort[] | undefined =>
  narrowed(model.compatibility?.reasoningEfforts, learned.get(keyOf(model)))

export const fit = (model: AcceptingModel, requested: ReasoningEffort): ReasoningEffort => {
  const accepted = acceptedFor(model)
  if (accepted === undefined || accepted.length === 0 || accepted.includes(requested)) return requested
  const rank = effortRank(requested)
  const above = accepted.filter((effort) => effortRank(effort) > rank)
  if (above.length > 0) return above.reduce((low, next) => (effortRank(next) < effortRank(low) ? next : low))
  return accepted.reduce((high, next) => (effortRank(next) > effortRank(high) ? next : high))
}

export const learn = (model: AcceptingModel, accepted: readonly ReasoningEffort[]): boolean => {
  const current = acceptedFor(model)
  const next = narrowed(current, accepted)
  if (next === undefined || next.length === 0) return false
  if (current !== undefined && current.length === next.length && current.every((effort) => next.includes(effort)))
    return false
  learned.set(keyOf(model), next)
  for (const listener of listeners) {
    try {
      listener(model, next)
    } catch {}
  }
  return true
}

export const clear = (): void => learned.clear()
