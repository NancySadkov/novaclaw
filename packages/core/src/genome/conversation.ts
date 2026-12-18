import { readLines } from "./read"
import { VisceralScan } from "../visceral/scan"

export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json }

export interface ToolCall {
  readonly type: "function"
  readonly function: { readonly name: string; readonly arguments: Readonly<Record<string, Json>> }
}

export interface ToolDefinition {
  readonly type: "function"
  readonly function: { readonly name: string; readonly description?: string; readonly parameters: Readonly<Record<string, Json>> }
}

export interface Message {
  readonly role: "user" | "assistant" | "tool"
  readonly content: string
  readonly reasoning_content?: string
  readonly tool_calls?: readonly ToolCall[]
  readonly learn?: false
}

export interface Example {
  readonly system?: string
  readonly messages: readonly Message[]
  readonly tools?: readonly ToolDefinition[]
}

export const answersTool = (message: Message): boolean =>
  message.role === "tool" || (message.role === "user" && VisceralScan.answeredName(message.content) !== undefined)

export const awaitsTool = (messages: readonly Message[], index: number): boolean => {
  const message = messages[index]
  if (message === undefined || message.role !== "assistant") return false
  if ((message.tool_calls?.length ?? 0) > 0 || VisceralScan.endsInCall(message.content)) return true
  const next = messages[index + 1]
  return next !== undefined && answersTool(next)
}

export const settledAt = (messages: readonly Message[], index: number): boolean =>
  messages[index]?.role === "assistant" && !awaitsTool(messages, index)

export const callsTool = (example: Example): boolean => example.messages.some((_, index) => awaitsTool(example.messages, index))

export const jsonl = (examples: readonly Example[]): string => examples.map((example) => JSON.stringify(example)).join("\n") + "\n"


export { readExamples, readLines, toolsOf, type Read } from "./read"

export const examplesIn = (text: string): Example[] => {
  const read = readLines(text)
  return read.ok ? read.examples : []
}

export const NO_THINK_SHARE = 20
export const NO_THINK_SHARE_MAX = 50

export const thinks = (example: Example): boolean =>
  example.messages.some((message) => message.role === "assistant" && message.reasoning_content !== undefined)

const unthought = (example: Example): Example => ({
  ...example,
  messages: example.messages.map((message) => {
    if (message.role !== "assistant" || message.reasoning_content === undefined) return message
    const { reasoning_content: _thinking, ...rest } = message
    return rest
  }),
})

export const mixedWithoutThinking = (examples: readonly Example[], percent: number): { readonly examples: Example[]; readonly added: number } => {
  const share = Math.min(Math.max(percent, 0), NO_THINK_SHARE_MAX) / 100
  const thinking = examples.filter(thinks)
  const already = examples.length - thinking.length
  const wanted = share >= 1 ? thinking.length : Math.round((share * examples.length - already) / (1 - share))
  const count = Math.min(Math.max(wanted, 0), thinking.length)
  const copies = Array.from({ length: count }, (_, index) => unthought(thinking[Math.floor((index * thinking.length) / count)]!))
  return { examples: [...examples, ...copies], added: count }
}
