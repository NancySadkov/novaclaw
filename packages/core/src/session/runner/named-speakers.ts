export * as NamedSpeakers from "./named-speakers"

import { Message } from "@novaclaw/llm"
import { isHarnessNoticeText, isSteerText } from "../steer-provenance"

const firstText = (message: Message): string =>
  message.content.find((part) => part.type === "text")?.text ?? ""

const fromTheHarness = (message: Message): boolean => {
  const text = firstText(message)
  return isSteerText(text) || isHarnessNoticeText(text)
}

export const name = (
  messages: readonly Message[],
  speakers: { readonly user: string; readonly agent: string },
): Message[] =>
  messages.map((message) => {
    if (message.role === "assistant") return new Message({ ...message, name: speakers.agent })
    if (message.role === "user" && !fromTheHarness(message)) return new Message({ ...message, name: speakers.user })
    return message
  })
