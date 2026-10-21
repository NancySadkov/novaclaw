import type { Translator } from "@/context/language"

export const TAXONOMIES = ["smart", "usual", "fast", "special"] as const
export type Taxonomy = (typeof TAXONOMIES)[number]

export const REQUIREMENTS = ["smart", "usual", "fast"] as const
export type Requirement = (typeof REQUIREMENTS)[number]

export const DEFAULT_TAXONOMY: Taxonomy = "usual"

export const classify = (value: string | undefined): Taxonomy =>
  value === "smart" || value === "usual" || value === "fast" || value === "special" ? value : DEFAULT_TAXONOMY

export const classifyRequirement = (value: string | undefined): Requirement | undefined =>
  value === "smart" || value === "usual" || value === "fast" ? value : undefined

const RANK: Readonly<Record<Requirement, number>> = { fast: 0, usual: 1, smart: 2 }

export const rankOf = (value: Taxonomy | undefined): number | undefined => {
  if (value === undefined) return RANK.usual
  return value === "special" ? undefined : RANK[value]
}

export const isBelow = (bound: Taxonomy, needs: Requirement): boolean => {
  const have = rankOf(bound)
  return have === undefined || have < RANK[needs]
}

export const taxonomyLabel = (t: Translator, value: Taxonomy): string => t(`taxonomy.${value}`)
