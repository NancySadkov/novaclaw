export interface TerminalMatch {
  row: number
  column: number
  length: number
}

export function findMatches(lines: readonly string[], query: string): TerminalMatch[] {
  if (!query) return []
  const needle = query.toLowerCase()
  const matches: TerminalMatch[] = []
  for (let row = 0; row < lines.length; row++) {
    const haystack = (lines[row] ?? "").toLowerCase()
    let from = 0
    for (;;) {
      const column = haystack.indexOf(needle, from)
      if (column === -1) break
      matches.push({ row, column, length: query.length })
      from = column + needle.length
    }
  }
  return matches
}

export function stepMatch(total: number, current: number | undefined, direction: "next" | "previous"): number {
  if (total <= 0) return -1
  if (current === undefined || current < 0 || current >= total) return direction === "next" ? 0 : total - 1
  return direction === "next" ? (current + 1) % total : (current - 1 + total) % total
}
