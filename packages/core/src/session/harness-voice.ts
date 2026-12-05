import { Message } from "@novaclaw/llm"
import { Reaction } from "../reaction"
import * as SteerProvenance from "./steer-provenance"

export const spokenTo = (text: string, operatorName: string): string =>
  SteerProvenance.spokenTo(Reaction.spokenTo(text, operatorName), operatorName)

export const messagesSpokenTo = (messages: readonly Message[], operatorName: string): Message[] =>
  messages.map((message) => {
    if (message.role !== "user") return message
    let changed = false
    const content = message.content.map((part) => {
      if (part.type !== "text") return part
      const spoken = spokenTo(part.text, operatorName)
      if (spoken === part.text) return part
      changed = true
      return { ...part, text: spoken }
    })
    return changed ? new Message({ ...message, content }) : message
  })
