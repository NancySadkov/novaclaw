
import { Message } from "@novaclaw/llm"
import { SystemPart } from "@novaclaw/llm"
import type { LLMRequest, ToolDefinition, ToolResultPart, ToolResultValue } from "@novaclaw/llm"
import type { SessionMessage } from "@novaclaw/schema/session-message"
import { Token } from "../../util/token"
import { applySteerProvenance } from "../steer-provenance"
import { ContextRedundancy } from "./context-redundancy"
import { ContextBudget } from "./context-budget"
import { PromptEstimate } from "./prompt-estimate"

export * as ContextPack from "./context-pack"

export const DEFAULT_CONTEXT_SIZE = 32_000
export const TOOL_CALL_OVERHEAD = 8

const toolCallCount = (message: Message) =>
  message.content.filter((part) => part.type === "tool-call" || part.type === "tool-result").length

export const estimateMessage = (message: Message, imagePatchPixels?: number): number => {
  return Token.estimateStructured(message.content, imagePatchPixels) + toolCallCount(message) * TOOL_CALL_OVERHEAD
}

export const estimateMessages = (messages: ReadonlyArray<Message>, imagePatchPixels?: number): number =>
  messages.reduce((total, message) => total + estimateMessage(message, imagePatchPixels), 0)

const estimateJson = (value: unknown, imagePatchPixels?: number): number =>
  Token.estimateStructured(value, imagePatchPixels)

export const budget = (input: {
  readonly contextSize: number
  readonly system: ReadonlyArray<SystemPart>
  readonly tools: ReadonlyArray<ToolDefinition>
  readonly maxTokens?: number | undefined
  readonly prefixCacheRetentionTokens?: number
  readonly imagePatchPixels?: number
  readonly promptCorrectionTokens?: number
  readonly promptMarginTokens?: number
  readonly minimumResponseReserveTokens?: number
}): number => {
  const systemTokens = input.system.reduce((total, part) => total + Token.estimate(part.text), 0)
  const toolTokens = estimateJson(input.tools, input.imagePatchPixels)
  const correction =
    input.promptCorrectionTokens !== undefined && Number.isFinite(input.promptCorrectionTokens)
      ? Math.trunc(input.promptCorrectionTokens)
      : 0
  const margin =
    input.promptMarginTokens !== undefined && Number.isFinite(input.promptMarginTokens)
      ? Math.max(0, Math.trunc(input.promptMarginTokens))
      : 0
  const available =
    PromptEstimate.capacity({
      contextTokens: input.contextSize,
      ...(input.minimumResponseReserveTokens === undefined
        ? {}
        : { minimumResponseReserveTokens: input.minimumResponseReserveTokens }),
    }).promptCeilingTokens -
    systemTokens -
    toolTokens -
    correction -
    margin
  return Math.max(0, Math.floor(available))
}

const localToolCallIds = (message: Message): string[] =>
  message.role === "assistant"
    ? message.content.flatMap((part) => (part.type === "tool-call" && part.providerExecuted !== true ? [part.id] : []))
    : []

const toolResultIds = (messages: ReadonlyArray<Message>): Set<string> => {
  const ids = new Set<string>()
  for (const message of messages) {
    if (message.role !== "tool") continue
    for (const part of message.content) if (part.type === "tool-result") ids.add(part.id)
  }
  return ids
}

const rendersNothing = (parts: ReadonlyArray<Message["content"][number]>): boolean =>
  parts.every((part) => part.type === "reasoning")

export const dropDanglingToolCalls = (messages: ReadonlyArray<Message>): Message[] => {
  const answered = toolResultIds(messages)
  return messages.flatMap((message) => {
    const dangling = localToolCallIds(message).filter((id) => !answered.has(id))
    if (dangling.length === 0) return [message]
    const remaining = message.content.filter((part) => !(part.type === "tool-call" && dangling.includes(part.id)))
    if (rendersNothing(remaining)) return []
    return [Message.make({ ...message, content: remaining })]
  })
}

export const dropOrphanTools = (messages: ReadonlyArray<Message>): Message[] => {
  const owned = new Set(messages.flatMap(localToolCallIds))
  return messages.filter((message) => {
    if (message.role !== "tool") return true
    return message.content.every((part) => part.type !== "tool-result" || (part.id !== "" && owned.has(part.id)))
  })
}

export const demoteSystemMessages = (messages: ReadonlyArray<Message>): Message[] =>
  messages.map((message) => {
    if (message.role !== "system") return message
    const text = message.content.map((part) => ("text" in part ? part.text : "")).join("\n")
    return Message.make({ ...message, role: "user", content: [Message.text(applySteerProvenance(text))] })
  })


export const MIN_ELIDABLE_TOKENS = 128

export const DOMINANT_TOOL_RESULT_MIN_TOKENS = 512
export const DOMINANT_TOOL_RESULT_PERCENT = 50

const soleToolResult = (message: Message): ToolResultPart | undefined => {
  if (message.role !== "tool" || message.content.length !== 1) return undefined
  const part = message.content[0]!
  return part.type === "tool-result" ? part : undefined
}

const resultSignalText = (result: ToolResultValue): string | undefined => {
  if (result.type === "content") {
    const entries = result.value
    if (!Array.isArray(entries)) return undefined
    const texts: string[] = []
    for (const entry of entries) {
      if (entry.type !== "text") return undefined
      texts.push(entry.text)
    }
    return texts.join("\n")
  }
  if (typeof result.value === "string") return result.value
  try {
    return JSON.stringify(result.value) ?? undefined
  } catch {
    return undefined
  }
}

const callIdentity = (name: string, input: unknown): string | undefined => {
  try {
    const encoded = JSON.stringify([name, input])
    return encoded === undefined ? undefined : encoded
  } catch {
    return undefined
  }
}

interface ToolExchange {
  readonly key: string
  readonly name: string
  readonly target?: string
  readonly owner: number
}

const diagnosticTarget = (input: unknown): string | undefined => {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined
  for (const key of ["path", "file", "url"] as const) {
    const value = (input as Record<string, unknown>)[key]
    if (typeof value !== "string") continue
    const trimmed = value.trim()
    if (trimmed.length === 0) continue
    if (key !== "url") return trimmed.slice(0, 240)
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined
      parsed.username = ""
      parsed.password = ""
      parsed.search = ""
      parsed.hash = ""
      return parsed.toString().slice(0, 240)
    } catch {
      return undefined
    }
  }
  return undefined
}

const toolExchanges = (messages: ReadonlyArray<Message>): Array<ToolExchange | undefined> => {
  const pending = new Map<string, Array<ToolExchange | undefined>>()
  const exchanges: Array<ToolExchange | undefined> = new Array(messages.length).fill(undefined)
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    for (const part of message.content) {
      if (part.type !== "tool-call") continue
      const identity = part.providerExecuted === true ? undefined : callIdentity(part.name, part.input)
      const slot =
        identity === undefined
          ? undefined
          : { key: identity, name: part.name, target: diagnosticTarget(part.input), owner: index }
      const queue = pending.get(part.id)
      if (queue === undefined) pending.set(part.id, [slot])
      else queue.push(slot)
    }
    let settled: ToolExchange | undefined
    for (const part of message.content) {
      if (part.type !== "tool-result") continue
      const call = pending.get(part.id)?.shift()
      if (call === undefined) continue
      settled = {
        key: `${call.key} ${part.result.type}`,
        name: call.name,
        ...(call.target === undefined ? {} : { target: call.target }),
        owner: call.owner,
      }
    }
    if (soleToolResult(message) !== undefined) exchanges[index] = settled
  }
  return exchanges
}

interface RedundancyMatch {
  readonly redundancy: ContextRedundancy.Redundancy
  readonly exchange: ToolExchange
  readonly repeatedTokens: number
}

const analyzeRedundancy = (
  messages: Message[],
  estimates: ReadonlyArray<number>,
  imagePatchPixels?: number,
): {
  readonly matches: ReadonlyArray<RedundancyMatch>
  readonly exchanges: ReadonlyArray<ToolExchange | undefined>
} => {
  const exchanges = toolExchanges(messages)

  const collapsible: Array<ToolResultPart | undefined> = new Array(messages.length).fill(undefined)
  const repeats = new Map<string, number>()
  for (let index = 0; index < messages.length; index++) {
    const exchange = exchanges[index]
    if (exchange === undefined) continue
    const message = messages[index]!
    if ((estimates[index] ?? estimateMessage(message, imagePatchPixels)) < MIN_ELIDABLE_TOKENS) continue
    const part = soleToolResult(message)
    if (part === undefined) continue
    collapsible[index] = part
    repeats.set(exchange.key, (repeats.get(exchange.key) ?? 0) + 1)
  }
  const items = collapsible.map((part, index): ContextRedundancy.RedundancyItem | undefined => {
    if (part === undefined) return undefined
    const key = exchanges[index]!.key
    if ((repeats.get(key) ?? 0) < 2) return undefined
    const text = resultSignalText(part.result)
    return text === undefined ? undefined : { key, text }
  })

  const matches = ContextRedundancy.findRedundant(items).flatMap((redundancy): RedundancyMatch[] => {
    const exchange = exchanges[redundancy.index]
    if (exchange === undefined) return []
    if (exchange.owner > exchanges[redundancy.retainedIndex]!.owner) return []
    const message = messages[redundancy.index]!
    if (soleToolResult(message) === undefined) return []
    const repeatedTokens = estimates[redundancy.index] ?? estimateMessage(message, imagePatchPixels)
    return [{ redundancy, exchange, repeatedTokens }]
  })
  return { matches, exchanges }
}

const duplicateFindings = (matches: ReadonlyArray<RedundancyMatch>): SessionMessage.ContextFinding[] => {
  const groups = new Map<
    string,
    { name: string; target?: string; indexes: Set<number>; repeatedTokens: number; first: number }
  >()
  for (const match of matches) {
    const current = groups.get(match.exchange.key) ?? {
      name: match.exchange.name,
      ...(match.exchange.target === undefined ? {} : { target: match.exchange.target }),
      indexes: new Set<number>(),
      repeatedTokens: 0,
      first: match.redundancy.index,
    }
    current.indexes.add(match.redundancy.index)
    current.indexes.add(match.redundancy.retainedIndex)
    current.repeatedTokens += match.repeatedTokens
    groups.set(match.exchange.key, current)
  }
  return [...groups.values()]
    .sort((a, b) => a.first - b.first)
    .map((group) => ({
      kind: "duplicate-tool-output" as const,
      tool: group.name,
      ...(group.target === undefined ? {} : { target: group.target }),
      occurrences: group.indexes.size,
      repeatedTokens: group.repeatedTokens,
    }))
}

const dominantFinding = (
  messages: Message[],
  estimates: ReadonlyArray<number>,
  exchanges: ReadonlyArray<ToolExchange | undefined>,
): SessionMessage.ContextFinding | undefined => {
  const total = estimates.reduce((sum, tokens) => sum + tokens, 0)
  if (total === 0) return undefined
  let largest: { exchange: ToolExchange; tokens: number } | undefined
  for (let index = 0; index < messages.length; index++) {
    const exchange = exchanges[index]
    if (exchange === undefined || soleToolResult(messages[index]!) === undefined) continue
    const tokens = estimates[index]!
    if (largest === undefined || tokens > largest.tokens) largest = { exchange, tokens }
  }
  if (largest === undefined || largest.tokens < DOMINANT_TOOL_RESULT_MIN_TOKENS) return undefined
  const percent = Math.round((largest.tokens / total) * 1_000) / 10
  if (percent < DOMINANT_TOOL_RESULT_PERCENT) return undefined
  return {
    kind: "dominant-tool-output",
    tool: largest.exchange.name,
    ...(largest.exchange.target === undefined ? {} : { target: largest.exchange.target }),
    tokens: largest.tokens,
    percent,
  }
}

const contextFindings = (
  messages: Message[],
  estimates: ReadonlyArray<number>,
  imagePatchPixels?: number,
): SessionMessage.ContextFinding[] => {
  const { matches, exchanges } = analyzeRedundancy(messages, estimates, imagePatchPixels)
  const dominant = dominantFinding(messages, estimates, exchanges)
  return [...duplicateFindings(matches), ...(dominant === undefined ? [] : [dominant])]
}

export interface PackResult {
  readonly messages: Message[]
  readonly changed: boolean
  readonly repaired: number
  readonly estimatedTokens: number
  readonly fits: boolean
  readonly findings: ReadonlyArray<SessionMessage.ContextFinding>
}

export const pack = (
  messages: ReadonlyArray<Message>,
  budgetTokens: number,
  options: { readonly imagePatchPixels?: number } = {},
): PackResult => {
  const imagePatchPixels = options.imagePatchPixels
  const repaired = dropDanglingToolCalls(messages)
  const estimates = repaired.map((message) => estimateMessage(message, imagePatchPixels))
  const legal = demoteSystemMessages(dropOrphanTools(repaired))
  const estimatedTokens = estimateMessages(legal, imagePatchPixels)
  const overrun = estimatedTokens - budgetTokens
  return {
    messages: legal,
    changed: legal.length !== messages.length || legal.some((message, index) => message !== messages[index]),
    repaired: messages.length - legal.length,
    estimatedTokens,
    fits: overrun <= 0,
    findings: [
      ...contextFindings(repaired, estimates, imagePatchPixels),
      ...(overrun > 0
        ? [
            {
              kind: "budget-overrun" as const,
              limitTokens: budgetTokens,
              afterTokens: estimatedTokens,
              keptMessages: legal.length,
            },
          ]
        : []),
    ],
  }
}

const reportSystemOverrun = (input: {
  readonly system: ReadonlyArray<SystemPart>
  readonly contextSize: number
  readonly profile: ContextBudget.Profile
}): SessionMessage.ContextFinding[] => {
  const systemBefore = input.system.reduce((sum, part) => sum + Token.estimate(part.text), 0)
  const systemLimit = ContextBudget.cap(input.contextSize, input.profile.system)
  if (systemBefore <= systemLimit) return []
  return [
    {
      kind: "category-budget",
      category: "system",
      limitTokens: systemLimit,
      beforeTokens: systemBefore,
      afterTokens: systemBefore,
      affectedMessages: 0,
      protected: true,
    },
  ]
}

export const packRequest = (input: {
  readonly request: LLMRequest
  readonly contextSize: number | undefined
  readonly prefixCacheRetentionTokens?: number
  readonly profile?: ContextBudget.Profile
  readonly imagePatchPixels?: number
  readonly promptCorrectionTokens?: number
  readonly promptMarginTokens?: number
  readonly minimumResponseReserveTokens?: number
}): PackResult & { readonly contextSize: number; readonly system: ReadonlyArray<SystemPart> } => {
  const contextSize =
    input.contextSize !== undefined && input.contextSize > 0 ? input.contextSize : DEFAULT_CONTEXT_SIZE
  const promptMarginTokens =
    input.promptMarginTokens !== undefined && Number.isFinite(input.promptMarginTokens)
      ? Math.max(0, Math.trunc(input.promptMarginTokens))
      : PromptEstimate.unsupported(input.request, input.imagePatchPixels).marginTokens
  const historyBudget = budget({
    contextSize,
    system: input.request.system,
    tools: input.request.tools,
    maxTokens: input.request.generation?.maxTokens,
    prefixCacheRetentionTokens: input.prefixCacheRetentionTokens,
    imagePatchPixels: input.imagePatchPixels,
    promptCorrectionTokens: input.promptCorrectionTokens,
    promptMarginTokens,
    ...(input.minimumResponseReserveTokens === undefined
      ? {}
      : { minimumResponseReserveTokens: input.minimumResponseReserveTokens }),
  })
  const result = pack(input.request.messages, historyBudget, { imagePatchPixels: input.imagePatchPixels })
  const systemFindings =
    input.profile === undefined
      ? []
      : reportSystemOverrun({ system: input.request.system, contextSize, profile: input.profile })
  return { ...result, findings: [...systemFindings, ...result.findings], contextSize, system: input.request.system }
}
