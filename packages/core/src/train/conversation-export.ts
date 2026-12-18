export * as ConversationExport from "./conversation-export"

import type { Message } from "@novaclaw/llm"
import type { SessionMessage } from "../session/message"
import { toLLMMessages } from "../session/runner/to-llm-message"
import { Visceral } from "../visceral"
import * as Genome from "../genome/genome"
import * as Segment from "../genome/segment"
import type { Json, Message as Turn } from "../genome/conversation"
import { Perplexity } from "../perplexity/perplexity"
import { GeneStatistics } from "../gene-statistics/gene-statistics"
import { TokenTrace } from "../token-trace/token-trace"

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
    .map((part) => ({
      type: "function" as const,
      function: { name: part.name!, arguments: (part.input !== null && typeof part.input === "object" && !Array.isArray(part.input) ? part.input : {}) as Record<string, Json> },
    }))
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

export interface ItemStatistics {
  readonly tokens: number
  readonly surprisal: number
  readonly perplexity: number
  readonly genes?: GeneStatistics.Totals
}

export const itemStatistics = (scores: TokenTrace.Scores | undefined): ItemStatistics | undefined => {
  const score = Perplexity.itemScore(scores)
  if (scores === undefined || score === undefined) return undefined
  const genes = GeneStatistics.totalsOf([scores])
  return { ...score, ...(genes === undefined ? {} : { genes }) }
}

interface Sourced {
  readonly turn: Turn
  readonly reason?: ItemStatistics | undefined
  readonly you?: ItemStatistics | undefined
}

const sourcedOf = (message: SessionMessage.Message, words: Visceral.Words, trace: readonly TokenTrace.Entry[]): readonly Sourced[] => {
  const turns = toLLMMessages([message], modelOf(message), undefined, undefined, "agent", undefined, words).flatMap(turnsOf)
  if (message.type !== "assistant" || trace.length === 0) return turns.map((turn) => ({ turn }))
  let reason = itemStatistics(TokenTrace.byChannel(trace, message.id, "reason"))
  let you = itemStatistics(TokenTrace.byChannel(trace, message.id, "you"))
  return turns.map((turn) => {
    if (turn.role !== "assistant") return { turn }
    const ownReason = turn.reasoning_content === undefined ? undefined : reason
    const ownYou = turn.content === "" ? undefined : you
    if (ownReason !== undefined) reason = undefined
    if (ownYou !== undefined) you = undefined
    return { turn, reason: ownReason, you: ownYou }
  })
}

const withStatistics = (segment: Segment.Segment, sourced: readonly Sourced[]): Segment.Segment => {
  const stats = new Map<string, ItemStatistics[]>()
  for (const each of sourced) {
    if (each.reason !== undefined && each.turn.role === "assistant" && each.turn.reasoning_content !== undefined) {
      const key = Segment.tagged("reason", each.turn.reasoning_content)
      stats.set(key, [...(stats.get(key) ?? []), each.reason])
    }
    if (each.you !== undefined) {
      const key = Segment.tagged("you", each.turn.content)
      stats.set(key, [...(stats.get(key) ?? []), each.you])
    }
  }
  if (stats.size === 0) return segment
  return segment.flatMap((element) => {
    const measured = stats.get(element)?.shift()
    return measured === undefined ? [element] : [element, Segment.tagged("stat", JSON.stringify(measured))]
  })
}

export const conversationOf = (
  messages: readonly SessionMessage.Message[],
  note: string,
  words: Visceral.Words = Visceral.DEFAULT_WORDS,
  trace: readonly TokenTrace.Entry[] = [],
): Segment.Segment => {
  const sourced = messages.flatMap((message) => sourcedOf(message, words, trace))
  return withStatistics(
    Segment.segmentOf(
      sourced.map((each) => each.turn),
      { note, sharedSystem: true },
    ),
    sourced,
  )
}

export const document = (input: {
  readonly agentName: string
  readonly userName: string
  readonly conversation: Segment.Segment
  readonly exported: number
}): Genome.Document => {
  const fresh = Genome.blank(input.agentName, input.userName)
  return {
    ...fresh,
    description: `Exported from a chat on ${new Date(input.exported).toISOString().slice(0, 10)}.`,
    sections: [{ id: "exported", title: "Exported chat", kind: "other", on: true, weight: 1, germline: true, splice: "none", segments: [input.conversation] }],
  }
}
