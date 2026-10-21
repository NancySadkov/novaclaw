
export const BEFORE_ALL = "msg_"

const EMPTY: readonly never[] = []

export function selectVisibleMessages<T extends { id: string }>(
  messages: readonly T[],
  revertMessageID?: string,
): readonly T[] {
  if (!revertMessageID) return messages
  const index = messages.findIndex((message) => message.id === revertMessageID)
  if (index === 0) return EMPTY as readonly T[]
  if (index > 0) return messages.slice(0, index)
  return messages.filter((message) => message.id < revertMessageID)
}

export function selectRolledMessages<T extends { id: string }>(
  messages: readonly T[],
  revertMessageID?: string,
): readonly T[] {
  if (!revertMessageID) return EMPTY as readonly T[]
  const index = messages.findIndex((message) => message.id === revertMessageID)
  if (index === 0) return messages
  if (index > 0) return messages.slice(index)
  return messages.filter((message) => message.id >= revertMessageID)
}

export function commitBoundaryID(messages: readonly { id: string }[], targetID: string): string | undefined {
  const index = messages.findIndex((message) => message.id === targetID)
  if (index < 0) return undefined
  const prefix = messages.slice(0, index) as readonly { id: string; type?: string }[]
  if (
    prefix.length > 0 &&
    prefix.every((message) => message.type === "agent-switched" || message.type === "model-switched")
  )
    return BEFORE_ALL
  return messages[index - 1]?.id ?? BEFORE_ALL
}

export function nextMessageID(messages: readonly { id: string }[], afterID: string): string | undefined {
  const index = messages.findIndex((message) => message.id === afterID)
  if (index >= 0) return messages[index + 1]?.id
  return messages.find((message) => message.id > afterID)?.id
}

export function undoTargetID(users: readonly { id: string }[], revertMessageID?: string): string | undefined {
  return selectVisibleMessages(users, revertMessageID).at(-1)?.id
}
