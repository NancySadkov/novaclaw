export * as ConversationExport from "./conversation-export"

import type { Message } from "@novaclaw/llm"
import type { SessionMessage } from "../session/message"
import { toLLMMessages } from "../session/runner/to-llm-message"
import { Visceral } from "../visceral"
import * as TrainPersona from "./persona"

type Turn =
  | { readonly role: "user" | "tool"; readonly content: string }
  | {
      readonly role: "assistant"
      readonly content: string
      readonly reasoning_content?: string
      readonly tool_calls?: readonly { readonly type: "function"; readonly function: { readonly name: string; readonly arguments: unknown } }[]
      readonly learn?: false
    }

export interface Conversation {
  readonly note: string
  readonly messages: readonly Turn[]
}

type Part = { readonly type: string; readonly text?: string; readonly name?: string; readonly input?: unknown; readonly result?: unknown }

const partsOf = (message: Message): readonly Part[] =>
  typeof message.content === "string" ? [{ type: "text", text: message.content }] : (message.content as readonly Part[])

const texts = (parts: readonly Part[], type: string): string =>
  parts
    .filter((part) => part.type === type && typeof part.text === "string" && part.text.trim() !== "")
    .map((part) => part.text!.trim())
    .join("\n\n")

const resultText = (result: unknown): string => {
  const tagged = result as { readonly type?: string; readonly value?: unknown } | undefined
  const value = tagged?.value
  if (typeof value === "string") return value
  if (Array.isArray(value))
    return value.map((entry) => (entry?.type === "text" && typeof entry.text === "string" ? entry.text : `[${entry?.type ?? "content"}]`)).join("\n")
  return JSON.stringify(value ?? null) ?? ""
}

const turnsOf = (message: Message): readonly Turn[] => {
  const parts = partsOf(message)
  if (message.role === "user") {
    const content = texts(parts, "text")
    return content === "" ? [] : [{ role: "user", content }]
  }
  if (message.role === "tool")
    return parts.filter((part) => part.type === "tool-result").map((part) => ({ role: "tool" as const, content: resultText(part.result) }))
  if (message.role !== "assistant") return []
  const content = texts(parts, "text").replace(/\n{3,}/g, "\n\n")
  const reasoning = texts(parts, "reasoning")
  const calls = parts
    .filter((part) => part.type === "tool-call" && typeof part.name === "string")
    .map((part) => ({ type: "function" as const, function: { name: part.name!, arguments: part.input ?? {} } }))
  if (content === "" && reasoning === "" && calls.length === 0) return []
  return [
    {
      role: "assistant",
      content,
      ...(reasoning === "" ? {} : { reasoning_content: reasoning }),
      ...(calls.length === 0 ? {} : { tool_calls: calls, learn: false as const }),
    },
  ]
}

const modelOf = (message: SessionMessage.Message) =>
  (message.type === "assistant" ? { id: String(message.model.id), provider: String(message.model.providerID) } : { id: "", provider: "" }) as never

export const conversationOf = (
  messages: readonly SessionMessage.Message[],
  note: string,
  words: Visceral.Words = Visceral.DEFAULT_WORDS,
): Conversation => ({
  note,
  messages: messages.flatMap((message) =>
    toLLMMessages([message], modelOf(message), undefined, undefined, "agent", undefined, words).flatMap(turnsOf),
  ),
})

export const document = (input: {
  readonly agentName: string
  readonly userName: string
  readonly conversation: Conversation
  readonly exported: number
}): Record<string, unknown> => ({
  format: TrainPersona.FORMAT,
  name: input.agentName,
  exported: input.exported,
  agent_name: input.agentName,
  user_name: input.userName,
  description: "",
  system_prompt: "",
  variables: [],
  tools: [],
  conversations: [input.conversation],
})
