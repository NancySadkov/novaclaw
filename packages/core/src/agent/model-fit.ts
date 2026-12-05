export * as AgentModelFit from "./model-fit"

import { ModelTaxonomy, type Requirement, type Taxonomy } from "../model-taxonomy"


export const below = (input: { readonly needs: Requirement; readonly bound: Taxonomy }): boolean => {
  const have = ModelTaxonomy.rankOf({ taxonomy: input.bound })
  return have === undefined || !ModelTaxonomy.satisfies(have, input.needs)
}

export const notice = (input: { needs: Requirement; bound: Taxonomy; model: string }): string =>
  `${opening(input.model)}, which is rated ${ModelTaxonomy.label(input.bound)} — your role is set up expecting a ` +
  `${ModelTaxonomy.label(input.needs)} model. Nothing is blocked and you should carry on. But say so plainly to the ` +
  `operator the first time it matters, work in smaller and more carefully checked steps than you ` +
  `otherwise would, and do not quietly take on something large as though nothing had changed.`

export const alreadyTold = (input: { readonly transcript: readonly string[]; readonly model: string }): boolean =>
  input.transcript.some((text) => text.includes(opening(input.model)))

export const opening = (model: string): string => `You are currently thinking with ${model}`
