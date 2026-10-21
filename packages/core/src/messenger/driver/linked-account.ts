export * as LinkedAccount from "./linked-account"


export const sentTracker = (capacity: number) => {
  const order: string[] = []
  const set = new Set<string>()
  const key = (chatID: string, messageID: string) => `${chatID}:${messageID}`
  return {
    add: (chatID: string, messageID: string) => {
      const item = key(chatID, messageID)
      if (set.has(item)) return
      set.add(item)
      order.push(item)
      if (order.length > capacity) {
        const evicted = order.shift()
        if (evicted !== undefined) set.delete(evicted)
      }
    },
    has: (chatID: string, messageID: string) => set.has(key(chatID, messageID)),
  }
}

export const isSelfMessage = (
  message: { readonly outgoing: boolean; readonly chatID: string; readonly messageID: string },
  selfID: string,
  wasSentByUs: boolean,
): boolean => {
  if (!message.outgoing) return false
  if (wasSentByUs) return true
  return message.chatID !== selfID
}
