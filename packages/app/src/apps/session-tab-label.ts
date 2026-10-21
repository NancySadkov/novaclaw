
export interface TabAgentLike {
  readonly id: string
  readonly name?: string | undefined
}

export const idToName = (id: string): string =>
  id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ") || id

export interface TabLabel {
  readonly text: string
  readonly tooltip: string | undefined
  readonly renameable: boolean
}

export function tabLabel(input: {
  readonly agent: string | undefined
  readonly title: string | undefined
  readonly agents: readonly TabAgentLike[]
}): TabLabel {
  const title = input.title?.trim()
  const agentID = input.agent?.trim()
  if (!agentID) return { text: title ?? "", tooltip: undefined, renameable: true }
  const record = input.agents.find((entry) => entry.id === agentID)
  const name = record?.name?.trim() || idToName(agentID)
  return {
    text: name,
    tooltip: title && title !== name ? title : undefined,
    renameable: false,
  }
}
