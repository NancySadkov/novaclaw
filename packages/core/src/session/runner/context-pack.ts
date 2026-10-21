
import { Message } from "@novaclaw/llm"
import { SystemPart } from "@novaclaw/llm"
import type { LLMRequest, ToolDefinition, ToolResultPart, ToolResultValue } from "@novaclaw/llm"
import type { SessionMessage } from "@novaclaw/schema/session-message"
import { Token } from "../../util/token"
import { applySteerProvenance, isHarnessNoticeText, isSteerText } from "../steer-provenance"
import { OldContext } from "../old-context"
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

export const OVERSIZED_MARKER_TOKENS = 512

export const oversizedMarker = (omittedChars: number, totalChars: number): string =>
  `[… ${omittedChars.toLocaleString("en-US")} of ${totalChars.toLocaleString("en-US")} characters of this ` +
  `message were NOT sent: it is larger than this model's entire context window, so no packing can fit it. ` +
  `The complete text is unchanged in the transcript. Ask for it in smaller parts, or switch this chat to a ` +
  `model with a larger window. …]`

const rewriteableText = (message: Message): string | undefined => {
  const parts = message.content
  if (parts.length === 0) return undefined
  if (!parts.every((part) => "text" in part && typeof part.text === "string")) return undefined
  return parts.map((part) => (part as { readonly text: string }).text).join("")
}

const safeBoundary = (text: string, index: number): number => {
  if (index <= 0 || index >= text.length) return index
  const code = text.charCodeAt(index - 1)
  return code >= 0xd800 && code <= 0xdbff ? index + 1 : index
}

export const boundOversizedMessage = (
  message: Message,
  allowanceTokens: number,
  imagePatchPixels?: number,
): Message | undefined => {
  if (estimateMessage(message, imagePatchPixels) <= allowanceTokens) return undefined
  const text = rewriteableText(message)
  if (text === undefined) return undefined
  const contentAllowance = Math.max(1, allowanceTokens - OVERSIZED_MARKER_TOKENS)
  const budgetChars = Token.charsFromTokens(contentAllowance)
  if (text.length <= budgetChars) return undefined
  const headChars = safeBoundary(text, Math.floor(budgetChars / 2))
  const tailChars = safeBoundary(text, text.length - (budgetChars - Math.floor(budgetChars / 2)))
  const head = text.slice(0, headChars)
  const tail = text.slice(tailChars)
  const omitted = text.length - head.length - tail.length
  if (omitted <= 0) return undefined
  return Message.make({
    ...message,
    content: [Message.text(`${head}\n\n${oversizedMarker(omitted, text.length)}\n\n${tail}`)],
  })
}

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
      outputTokens: input.maxTokens,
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

const firstTextPart = (message: Message): string | undefined => {
  for (const part of message.content) if (part.type === "text") return part.text
  return undefined
}

export const isRealUserMessage = (message: Message): boolean => {
  const text = firstTextPart(message) ?? ""
  return message.role === "user" && !isSteerText(text) && !isHarnessNoticeText(text)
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

export const ELISION_NOTICE_PREFIX = "[novaclaw: duplicate output elided"

export const elisionNotice = (toolName: string): string =>
  `${ELISION_NOTICE_PREFIX} — an equivalent result for this same \`${toolName}\` call appears later in this conversation]`

const soleToolResult = (message: Message): ToolResultPart | undefined => {
  if (message.role !== "tool" || message.content.length !== 1) return undefined
  const part = message.content[0]!
  return part.type === "tool-result" ? part : undefined
}

const toolResultOwners = (messages: ReadonlyArray<Message>): Array<number | undefined> => {
  const pending = new Map<string, number[]>()
  const owners: Array<number | undefined> = new Array(messages.length).fill(undefined)
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    for (const part of message.content) {
      if (part.type !== "tool-call") continue
      const queue = pending.get(part.id)
      if (queue === undefined) pending.set(part.id, [index])
      else queue.push(index)
    }
    let owner: number | undefined
    for (const part of message.content) {
      if (part.type !== "tool-result") continue
      owner = pending.get(part.id)?.shift()
    }
    if (soleToolResult(message) !== undefined) owners[index] = owner
  }
  return owners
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

export const preservesWireShape = (before: ReadonlyArray<Message>, after: ReadonlyArray<Message>): boolean => {
  if (before.length !== after.length) return false
  for (let index = 0; index < before.length; index++) {
    const original = before[index]!
    const rewritten = after[index]!
    if (original === rewritten) continue
    if (original.role !== rewritten.role) return false
    if (original.content.length !== rewritten.content.length) return false
    for (let position = 0; position < original.content.length; position++) {
      const source = original.content[position]!
      const target = rewritten.content[position]!
      if (source.type !== target.type) return false
      if (source.type === "tool-call" && target.type === "tool-call")
        if (
          source.id !== target.id ||
          source.name !== target.name ||
          source.providerExecuted !== target.providerExecuted
        )
          return false
      if (source.type === "tool-result" && target.type === "tool-result")
        if (source.id !== target.id || source.name !== target.name) return false
    }
  }
  return true
}

export interface ElisionResult {
  readonly messages: Message[]
  readonly elisions: ReadonlyArray<ContextRedundancy.Redundancy>
  readonly reclaimed: number
}

interface RedundancyMatch {
  readonly redundancy: ContextRedundancy.Redundancy
  readonly exchange: ToolExchange
  readonly notice: Message
  readonly saved: number
  readonly exact: boolean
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
    const part = soleToolResult(message)
    if (part === undefined) return []
    const notice = Message.make({
      ...message,
      content: [{ ...part, result: { type: "text" as const, value: elisionNotice(part.name) } }],
    })
    const saved =
      (estimates[redundancy.index] ?? estimateMessage(message, imagePatchPixels)) -
      estimateMessage(notice, imagePatchPixels)
    return saved > 0
      ? [
          {
            redundancy,
            exchange,
            notice,
            saved,
            exact: items[redundancy.index]?.text === items[redundancy.retainedIndex]?.text,
          },
        ]
      : []
  })
  return { matches, exchanges }
}

const duplicateFindings = (
  matches: ReadonlyArray<RedundancyMatch>,
  elidedIndexes: ReadonlySet<number>,
): SessionMessage.ContextFinding[] => {
  const groups = new Map<
    string,
    { name: string; target?: string; indexes: Set<number>; repeatedTokens: number; first: number; elided: boolean }
  >()
  for (const match of matches) {
    const current = groups.get(match.exchange.key) ?? {
      name: match.exchange.name,
      ...(match.exchange.target === undefined ? {} : { target: match.exchange.target }),
      indexes: new Set<number>(),
      repeatedTokens: 0,
      first: match.redundancy.index,
      elided: false,
    }
    current.indexes.add(match.redundancy.index)
    current.indexes.add(match.redundancy.retainedIndex)
    current.repeatedTokens += match.saved
    current.elided ||= elidedIndexes.has(match.redundancy.index)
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
      elided: group.elided,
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
  exchanges: ReadonlyArray<ToolExchange | undefined>,
  matches: ReadonlyArray<RedundancyMatch>,
  elidedIndexes: ReadonlySet<number>,
): SessionMessage.ContextFinding[] => {
  const dominant = dominantFinding(messages, estimates, exchanges)
  return [...duplicateFindings(matches, elidedIndexes), ...(dominant === undefined ? [] : [dominant])]
}

const applyRedundancy = (messages: Message[], matches: ReadonlyArray<RedundancyMatch>): ElisionResult => {
  const nothing: ElisionResult = { messages, elisions: [], reclaimed: 0 }
  if (matches.length === 0) return nothing
  const rewritten = [...messages]
  let reclaimed = 0
  for (const match of matches) {
    rewritten[match.redundancy.index] = match.notice
    reclaimed += match.saved
  }
  if (!preservesWireShape(messages, rewritten)) return nothing
  return { messages: rewritten, elisions: matches.map((match) => match.redundancy), reclaimed }
}

export const elideRedundant = (
  messages: Message[],
  estimates: ReadonlyArray<number>,
  imagePatchPixels?: number,
): ElisionResult => {
  return applyRedundancy(messages, analyzeRedundancy(messages, estimates, imagePatchPixels).matches)
}

type HistoryCategory = "messages" | "tool_output"

export const CATEGORY_RECLAMATION_MIN_BAND_TOKENS = 4_096
export const CATEGORY_RECLAMATION_MAX_BAND_TOKENS = 32_768

export const categoryReclamationBand = (cap: number): number =>
  Math.min(
    CATEGORY_RECLAMATION_MAX_BAND_TOKENS,
    Math.max(CATEGORY_RECLAMATION_MIN_BAND_TOKENS, Math.floor(Math.max(0, cap) / 4)),
  )

const reclamationFrontier = (used: number, cap: number): number => {
  const required = Math.max(0, used - Math.max(0, cap))
  if (required === 0) return 0
  const band = categoryReclamationBand(cap)
  return Math.ceil(required / band) * band
}

const historyCategory = (message: Message): HistoryCategory =>
  soleToolResult(message) === undefined ? "messages" : "tool_output"

const historyUsage = (
  messages: ReadonlyArray<Message>,
  estimates: ReadonlyArray<number>,
  imagePatchPixels?: number,
) => {
  const usage: Record<HistoryCategory, number> = { messages: 0, tool_output: 0 }
  messages.forEach((message, index) => {
    usage[historyCategory(message)] += estimates[index] ?? estimateMessage(message, imagePatchPixels)
  })
  return usage
}

const categoryNotice = (name: string): string =>
  `[novaclaw: older ${name} tool output omitted to preserve this context share]`

interface CategoryBudgetResult {
  readonly messages: Message[]
  readonly findings: SessionMessage.ContextFinding[]
}

const enforceHistoryBudgets = (
  messages: Message[],
  estimates: ReadonlyArray<number>,
  caps: Readonly<Record<HistoryCategory, number>>,
  imagePatchPixels?: number,
): CategoryBudgetResult => {
  const before = historyUsage(messages, estimates, imagePatchPixels)
  let working = [...messages]
  let workingEstimates = [...estimates]
  const affected: Record<HistoryCategory, number> = { messages: 0, tool_output: 0 }

  for (const category of ["tool_output"] as const) {
    const indexes = working.flatMap((message, index) => (historyCategory(message) === category ? [index] : []))
    let used = indexes.reduce((sum, index) => sum + workingEstimates[index]!, 0)
    const reclaimTo = reclamationFrontier(used, caps[category])
    let reclaimed = 0
    const newest = indexes.at(-1)
    for (const index of indexes) {
      if (reclaimed >= reclaimTo) break
      if (index === newest) continue
      const message = working[index]!
      const part = soleToolResult(message)
      if (part === undefined) continue
      const replacement = Message.make({
        ...message,
        content: [
          {
            ...part,
            result: { type: "text" as const, value: categoryNotice(part.name) },
          },
        ],
      })
      const next = estimateMessage(replacement, imagePatchPixels)
      const saved = workingEstimates[index]! - next
      if (saved <= 0) continue
      working[index] = replacement
      workingEstimates[index] = next
      used -= saved
      reclaimed += saved
      affected[category]++
    }
  }

  let messageUsed = historyUsage(working, workingEstimates, imagePatchPixels).messages
  const reclaimMessagesTo = reclamationFrontier(messageUsed, caps.messages)
  let reclaimedMessages = 0
  const anchor = working.findIndex(isRealUserMessage)
  const newest = working.length - 1
  const protectedMessages = new Set([anchor, newest])
  const owners = toolResultOwners(working)
  for (const category of ["tool_output"] as const) {
    const newestResult = working.findLastIndex((message) => historyCategory(message) === category)
    const owner = owners[newestResult]
    if (owner !== undefined) protectedMessages.add(owner)
  }
  const removed = new Set<number>()
  for (let index = 0; index < working.length && reclaimedMessages < reclaimMessagesTo; index++) {
    if (historyCategory(working[index]!) !== "messages" || protectedMessages.has(index)) continue
    removed.add(index)
    messageUsed -= workingEstimates[index]!
    reclaimedMessages += workingEstimates[index]!
    affected.messages++
  }
  if (removed.size > 0) {
    working = working.filter((_, index) => !removed.has(index))
    working = dropOrphanTools(dropDanglingToolCalls(working))
    workingEstimates = working.map((message) => estimateMessage(message, imagePatchPixels))
  }

  const after = historyUsage(working, workingEstimates, imagePatchPixels)
  const findings = (["messages", "tool_output"] as const).flatMap(
    (category): SessionMessage.ContextFinding[] =>
      before[category] <= caps[category]
        ? []
        : [
            {
              kind: "category-budget",
              category,
              limitTokens: caps[category],
              beforeTokens: before[category],
              afterTokens: after[category],
              affectedMessages: affected[category],
              protected: after[category] > caps[category],
            },
          ],
  )
  return { messages: working, findings }
}

export interface PackResult {
  readonly messages: Message[]
  readonly changed: boolean
  readonly dropped: number
  readonly droppedMessages: ReadonlyArray<Message>
  readonly estimatedTokens: number
  readonly fits: boolean
  readonly elided: number
  readonly findings: ReadonlyArray<SessionMessage.ContextFinding>
}

const droppedFrom = (messages: ReadonlyArray<Message>, kept: ReadonlyArray<Message>): ReadonlyArray<Message> => {
  const keptObjects = new Set<Message>(kept)
  const keptIDs = new Set(kept.flatMap((message) => (message.id === undefined ? [] : [message.id])))
  return messages.filter(
    (message) => !keptObjects.has(message) && !(message.id !== undefined && keptIDs.has(message.id)),
  )
}

export const pack = (
  messages: ReadonlyArray<Message>,
  budgetTokens: number,
  options: {
    readonly historyCaps?: Readonly<Record<HistoryCategory, number>>
    readonly imagePatchPixels?: number
    readonly hard?: boolean
    readonly evict?: boolean
  } = {},
): PackResult => {
  const imagePatchPixels = options.imagePatchPixels
  const repaired = dropDanglingToolCalls(messages)
  let working = repaired
  let estimates = repaired.map((message) => estimateMessage(message, imagePatchPixels))
  let total = estimates.reduce((sum, tokens) => sum + tokens, 0)
  let elided = 0
  let elidedIndexes = new Set<number>()
  const analysisEstimates = estimates
  const analysis = analyzeRedundancy(repaired, analysisEstimates, imagePatchPixels)
  let budgetFindings: SessionMessage.ContextFinding[] = []
  const categoryOverflow =
    options.historyCaps === undefined
      ? false
      : Object.entries(historyUsage(repaired, estimates, imagePatchPixels)).some(
          ([category, used]) => used > options.historyCaps![category as HistoryCategory],
        )

  const overflow = total > budgetTokens || categoryOverflow
  const applicable = overflow ? analysis.matches : analysis.matches.filter((match) => match.exact)
  if (options.evict !== false && applicable.length > 0) {
    const reclaimed = applyRedundancy(repaired, applicable)
    if (reclaimed.messages !== repaired) {
      working = reclaimed.messages
      elided = reclaimed.elisions.length
      elidedIndexes = new Set(reclaimed.elisions.map((item) => item.index))
      estimates = working.map((message) => estimateMessage(message, imagePatchPixels))
      total = estimates.reduce((sum, tokens) => sum + tokens, 0)
    }
  }

  if (options.evict !== false && options.historyCaps !== undefined) {
    const budgeted = enforceHistoryBudgets(working, estimates, options.historyCaps, imagePatchPixels)
    if (budgeted.messages.length !== working.length || budgeted.messages.some((message, i) => message !== working[i])) {
      working = budgeted.messages
      estimates = working.map((message) => estimateMessage(message, imagePatchPixels))
      total = estimates.reduce((sum, tokens) => sum + tokens, 0)
    }
    budgetFindings = budgeted.findings
  }

  if (total <= budgetTokens) {
    const survivors = dropOrphanTools(working)
    const legal = demoteSystemMessages(survivors)
    const changed = legal.length !== messages.length || legal.some((message, i) => message !== messages[i])
    return {
      messages: legal,
      changed,
      dropped: messages.length - legal.length,
      droppedMessages: droppedFrom(messages, survivors),
      estimatedTokens: total,
      fits: estimateMessages(legal, imagePatchPixels) <= budgetTokens,
      elided,
      findings: [
        ...contextFindings(repaired, analysisEstimates, analysis.exchanges, analysis.matches, elidedIndexes),
        ...budgetFindings,
      ],
    }
  }

  const conversationEnd = working.findLastIndex((message) => message.role === "assistant" || isRealUserMessage(message))
  const keepThrough = options.hard === true && conversationEnd >= 0 ? conversationEnd : working.length - 1
  const newestConversation = working[keepThrough]
  let kept: Message[]
  if (options.evict === false) {
    kept = dropOrphanTools(working)
  } else {
    let used = 0
    let start = working.length
    for (let i = working.length - 1; i >= 0; i--) {
      const next = used + estimates[i]!
      if (next > budgetTokens && start < working.length && i < keepThrough) break
      used = next
      start = i
    }
    kept = dropOrphanTools(working.slice(start))

    if (options.hard !== true) {
      if (kept.length === 0 || kept.every((message) => message.role === "tool")) {
        let newestAssistant = -1
        for (let i = working.length - 1; i >= 0; i--) {
          if (working[i]!.role === "assistant") {
            newestAssistant = i
            break
          }
        }
        if (newestAssistant >= 0) kept = dropOrphanTools(working.slice(newestAssistant))
      }

      if (!kept.some(isRealUserMessage)) {
        const anchor = working.findLast(isRealUserMessage)
        if (anchor !== undefined) kept = [anchor, ...kept]
      }
    }
  }

  let survivors = kept
  kept = demoteSystemMessages(survivors)
  let keptTokens = estimateMessages(kept, imagePatchPixels)
  if (options.hard === true) {
    while (kept.length > 1 && keptTokens > budgetTokens && survivors[0] !== newestConversation) {
      kept = demoteSystemMessages(dropOrphanTools(kept.slice(1)))
      survivors = dropOrphanTools(survivors.slice(1))
      keptTokens = estimateMessages(kept, imagePatchPixels)
    }
  }
  const overrun = keptTokens - budgetTokens
  return {
    messages: kept,
    changed: true,
    dropped: messages.length - kept.length,
    droppedMessages: droppedFrom(messages, survivors),
    estimatedTokens: keptTokens,
    fits: overrun <= 0,
    elided,
    findings: [
      ...contextFindings(repaired, analysisEstimates, analysis.exchanges, analysis.matches, elidedIndexes),
      ...budgetFindings,
      ...(overrun > 0
        ? [
            {
              kind: "budget-overrun" as const,
              limitTokens: budgetTokens,
              afterTokens: keptTokens,
              keptMessages: kept.length,
              droppedMessages: messages.length - kept.length,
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
  const findings: SessionMessage.ContextFinding[] = []
  if (systemBefore > systemLimit)
    findings.push({
      kind: "category-budget",
      category: "system",
      limitTokens: systemLimit,
      beforeTokens: systemBefore,
      afterTokens: systemBefore,
      affectedMessages: 0,
      protected: true,
    })
  return findings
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
  readonly hard?: boolean
  readonly evict?: boolean
  readonly droppedContextFile?: string
}): PackResult & { readonly contextSize: number; readonly system: ReadonlyArray<SystemPart> } => {
  const contextSize =
    input.contextSize !== undefined && input.contextSize > 0 ? input.contextSize : DEFAULT_CONTEXT_SIZE
  const systemFindings =
    input.profile === undefined
      ? []
      : reportSystemOverrun({
          system: input.request.system,
          contextSize,
          profile: input.profile,
        })
  const promptMarginTokens =
    input.promptMarginTokens !== undefined && Number.isFinite(input.promptMarginTokens)
      ? Math.max(0, Math.trunc(input.promptMarginTokens))
      : PromptEstimate.unsupported(input.request, input.imagePatchPixels).marginTokens
  const droppedContextPart =
    input.droppedContextFile === undefined ? undefined : OldContext.part(input.droppedContextFile)
  const archiveMessage =
    droppedContextPart === undefined ? undefined : Message.user(applySteerProvenance(droppedContextPart.text))
  const archiveTokens = archiveMessage === undefined ? 0 : estimateMessage(archiveMessage, input.imagePatchPixels)
  const correctedBudget = budget({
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
  const result = pack(input.request.messages, Math.max(0, correctedBudget - archiveTokens), {
    imagePatchPixels: input.imagePatchPixels,
    ...(input.hard === true ? { hard: true } : {}),
    ...(input.evict === false ? { evict: false } : {}),
    ...(input.profile === undefined
      ? {}
      : {
          historyCaps: {
            messages: ContextBudget.cap(contextSize, input.profile.messages),
            tool_output: ContextBudget.cap(contextSize, input.profile.tool_output),
          },
        }),
  })
  return {
    ...result,
    messages:
      archiveMessage !== undefined && result.dropped > 0 ? [...result.messages, archiveMessage] : result.messages,
    estimatedTokens: result.estimatedTokens + (archiveMessage !== undefined && result.dropped > 0 ? archiveTokens : 0),
    changed: result.changed,
    findings: [...systemFindings, ...result.findings],
    contextSize,
    system: input.request.system,
  }
}
