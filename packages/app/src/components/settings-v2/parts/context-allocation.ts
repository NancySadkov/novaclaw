
export const ALLOCATION_CATEGORIES = ["system", "messages", "tool_output"] as const
export type AllocationCategory = (typeof ALLOCATION_CATEGORIES)[number]

export const ALLOCATION_PROFILES = ["officer", "sub-agent"] as const
export type AllocationProfile = (typeof ALLOCATION_PROFILES)[number]

export const DEFAULT_ALLOCATION: Readonly<Record<AllocationProfile, Readonly<Record<AllocationCategory, number>>>> = {
  officer: { system: 29, messages: 47, tool_output: 24 },
  "sub-agent": { system: 29, messages: 36, tool_output: 35 },
}

export const allocationShares = (
  profile: AllocationProfile,
  stored: Partial<Record<AllocationCategory, number>> | undefined,
): readonly number[] => ALLOCATION_CATEGORIES.map((category) => stored?.[category] ?? DEFAULT_ALLOCATION[profile][category])

export const allocationRecord = (shares: readonly number[]): Record<AllocationCategory, number> =>
  Object.fromEntries(ALLOCATION_CATEGORIES.map((category, index) => [category, shares[index]!])) as Record<
    AllocationCategory,
    number
  >

export const moveBoundary = (shares: readonly number[], boundary: number, delta: number): readonly number[] => {
  const left = shares[boundary]
  const right = shares[boundary + 1]
  if (left === undefined || right === undefined) return shares
  const moved = Math.max(-left, Math.min(right, Math.round(delta)))
  const next = [...shares]
  next[boundary] = left + moved
  next[boundary + 1] = right - moved
  return next
}
