
export interface Recipe {
  name: string
  description: string
  manual: string
  enabled?: boolean
}

export const NAME_PATTERN = /^[a-z0-9][a-z0-9-_]{0,63}$/
export const MAX_DESCRIPTION_CHARS = 300
export const MAX_MANUAL_CHARS = 8_192

export type RecipeRefusal = "name" | "description" | "manual" | "duplicate"

export type RecipeSavePlan =
  | { readonly ok: true; readonly next: readonly Recipe[] }
  | { readonly ok: false; readonly reason: RecipeRefusal }

export function planRecipeSave(input: {
  readonly recipes: readonly Recipe[]
  readonly editing: string
  readonly name: string
  readonly description: string
  readonly manual: string
}): RecipeSavePlan {
  const name = input.name.trim()
  const description = input.description.trim()
  const manual = input.manual.trim()
  if (!NAME_PATTERN.test(name)) return { ok: false, reason: "name" }
  if (!description || description.length > MAX_DESCRIPTION_CHARS) return { ok: false, reason: "description" }
  if (!manual || manual.length > MAX_MANUAL_CHARS) return { ok: false, reason: "manual" }
  if (input.recipes.some((recipe) => recipe.name === name && recipe.name !== input.editing))
    return { ok: false, reason: "duplicate" }
  const kept = input.recipes.find((recipe) => recipe.name === input.editing)
  const others = input.recipes.filter((recipe) => recipe.name !== input.editing)
  return {
    ok: true,
    next: [...others, { name, description, manual, ...(kept?.enabled === false ? { enabled: false } : {}) }],
  }
}
