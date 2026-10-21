
export const UNKNOWN_TOOL_LIST_BUDGET = 800

const canonical = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "")

const rank = (target: string, key: string) => {
  if (key === target) return 3_000 + key.length
  if (target.startsWith(key)) return 2_000 + key.length
  if (key.startsWith(target)) return 1_000 + target.length
  return 0
}

export const closestToolName = (name: string, available: Iterable<string>): string | undefined => {
  const target = canonical(name)
  if (target.length < 2) return undefined
  let best: string | undefined
  let score = 0
  let tied = false
  for (const candidate of available) {
    const key = canonical(candidate)
    if (key.length < 2) continue
    const current = rank(target, key)
    if (current === 0 || current < score) continue
    if (current === score) {
      if (candidate !== best) tied = true
      continue
    }
    score = current
    best = candidate
    tied = false
  }
  return tied ? undefined : best
}

export const unknownToolMessage = (name: string, available: Iterable<string>): string => {
  const names = Array.from(available)
  if (names.length === 0)
    return (
      `Unknown tool: ${name}. Nothing ran — no tools are available in this turn. Do not invent a tool or ` +
      `write a call as text; answer in your reply instead.`
    )
  const hint = closestToolName(name, names)
  const shown: Array<string> = []
  let budget = UNKNOWN_TOOL_LIST_BUDGET
  for (const candidate of names) {
    budget -= candidate.length + 2
    if (budget < 0 && shown.length > 0) break
    shown.push(candidate)
  }
  const listed =
    shown.length === names.length
      ? `Available tools: ${shown.join(", ")}.`
      : `Available tools (${shown.length} of ${names.length}): ${shown.join(", ")}, and ${names.length - shown.length} more.`
  return (
    `Unknown tool: ${name}. Nothing ran. ${hint ? `Did you mean "${hint}"? ` : ""}${listed} ` +
    `Use one of these exact advertised names — do not invent a tool or write a call as text.`
  )
}
