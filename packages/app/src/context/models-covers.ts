export const pruneCovers = (input: {
  readonly removed: readonly string[]
  readonly listed: readonly string[]
}): string[] | undefined => {
  if (input.listed.length === 0) return undefined
  const listed = new Set(input.listed)
  const kept = input.removed.filter((key) => listed.has(key))
  return kept.length === input.removed.length ? undefined : kept
}
