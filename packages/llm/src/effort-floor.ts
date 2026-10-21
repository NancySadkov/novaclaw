export * as EffortFloor from "./effort-floor"

import { effortRank } from "./provider-error"
import type { ReasoningEffort } from "./schema"

type ModelKey = { readonly provider: string; readonly id: string }

type FlooredModel = ModelKey & { readonly compatibility?: { readonly reasoningEffortFloor?: ReasoningEffort } }

const keyOf = (model: ModelKey) => `${model.provider}/${model.id}`

const learned = new Map<string, ReasoningEffort>()

export type Listener = (model: ModelKey, floor: ReasoningEffort) => void

const listeners = new Set<Listener>()

export const onLearned = (listener: Listener): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const higher = (a: ReasoningEffort | undefined, b: ReasoningEffort | undefined): ReasoningEffort | undefined =>
  a === undefined ? b : b === undefined ? a : effortRank(b) > effortRank(a) ? b : a

export const floorFor = (model: FlooredModel): ReasoningEffort | undefined =>
  higher(model.compatibility?.reasoningEffortFloor, learned.get(keyOf(model)))

export const raise = (model: FlooredModel, requested: ReasoningEffort): ReasoningEffort =>
  higher(requested, floorFor(model)) ?? requested

export const learn = (model: FlooredModel, floor: ReasoningEffort): boolean => {
  const current = floorFor(model)
  if (current !== undefined && effortRank(floor) <= effortRank(current)) return false
  learned.set(keyOf(model), floor)
  for (const listener of listeners) {
    try {
      listener(model, floor)
    } catch {}
  }
  return true
}

export const clear = (): void => learned.clear()
