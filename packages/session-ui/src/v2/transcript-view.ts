const isSetupMarker = (message: { type: string }) =>
  message.type === "agent-switched" || message.type === "model-switched"

export function selectTranscriptMessages<T extends { type: string }>(messages: readonly T[]): readonly T[] {
  const firstReal = messages.findIndex((message) => !isSetupMarker(message))
  if (firstReal < 0) return []
  if (firstReal === 0) return messages
  return messages.slice(firstReal)
}
