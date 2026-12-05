const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export const withNameVariables = <T>(
  value: T,
  names: { readonly agent?: string; readonly user?: string },
): { readonly value: T; readonly count: number } => {
  const rules = [
    { name: names.agent?.trim(), mark: "#<AGENTNAME>" },
    { name: names.user?.trim(), mark: "#<USERNAME>" },
  ].flatMap((rule) =>
    rule.name === undefined || rule.name === ""
      ? []
      : [{ pattern: new RegExp(`(?<![\\w#<])${escaped(rule.name)}(?!\\w)`, "g"), mark: rule.mark }],
  )
  let count = 0
  const walk = (item: unknown): unknown => {
    if (typeof item === "string")
      return rules.reduce(
        (text, rule) =>
          text.replace(rule.pattern, () => {
            count++
            return rule.mark
          }),
        item,
      )
    if (Array.isArray(item)) return item.map(walk)
    if (item !== null && typeof item === "object")
      return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, key === "note" ? inner : walk(inner)]))
    return item
  }
  return { value: walk(value) as T, count }
}
