export * as ModelTaxonomy from "./model-taxonomy"

import { ModelV2 } from "./model"


export const Taxonomy = ModelV2.Taxonomy
export type Taxonomy = ModelV2.Taxonomy

export const Rank = ModelV2.Rank
export type Rank = ModelV2.Rank

export const Requirement = ModelV2.Requirement
export type Requirement = ModelV2.Requirement

export const DEFAULT_TAXONOMY = ModelV2.DEFAULT_TAXONOMY

export const ALL: readonly Taxonomy[] = ["smart", "usual", "fast", "special"]

export const RANKS: readonly Rank[] = ["smart", "usual", "fast"]

export const REQUIREMENTS: readonly Requirement[] = ["smart", "usual", "fast"]

const ORDER: Readonly<Record<Rank, number>> = { fast: 0, usual: 1, smart: 2 }

const SHORTFALL = 10

export const rank = (value: Rank): number => ORDER[value]

export const of = (model: { readonly taxonomy?: Taxonomy | undefined }): Taxonomy => model.taxonomy ?? DEFAULT_TAXONOMY

export const rankOf = (model: { readonly taxonomy?: Taxonomy | undefined }): Rank | undefined => {
  const classification = of(model)
  return classification === "special" ? undefined : classification
}

export const label = (taxonomy: Taxonomy): string =>
  taxonomy === "smart" ? "Smart" : taxonomy === "usual" ? "Usual" : taxonomy === "fast" ? "Fast" : "Special"

export const autoSelectable = (model: { readonly taxonomy?: Taxonomy | undefined; readonly lora?: unknown }): boolean =>
  model.lora === undefined && rankOf(model) !== undefined

export const satisfies = (have: Rank, want: Requirement): boolean => ORDER[have] >= ORDER[want]

export const fit = (have: Rank, want: Requirement): number => {
  const distance = ORDER[have] - ORDER[want]
  if (distance === 0) return 0
  if (distance > 0) return -distance
  return -(SHORTFALL + -distance)
}

export const fitOf = (model: { readonly taxonomy?: Taxonomy | undefined }, want: Requirement): number => {
  const have = rankOf(model)
  return have === undefined ? Number.NEGATIVE_INFINITY : fit(have, want)
}

export const requestModel = (input: {
  readonly taxonomy: Requirement | undefined
  readonly available: readonly ModelV2.Info[]
}): readonly ModelV2.Info[] => {
  const wanted = input.taxonomy
  return input.available.filter((model) => {
    const have = rankOf(model)
    return have !== undefined && (wanted === undefined || satisfies(have, wanted))
  })
}
