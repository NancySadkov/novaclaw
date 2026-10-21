export * as CompactionPrune from "./compaction-prune"


import type { DateTime } from "effect"
import { SessionMessage } from "./message"
import { isRealUserTurn } from "./steer-provenance"
import { Token } from "../util/token"

export const PROTECT_TOOL_OUTPUT_TOKENS = 40_000

export const PROTECT_RECENT_TURNS = 2

export const MIN_RECLAIM_TOKENS = 20_000

export const EXEMPT_TOOLS: readonly string[] = []

export const ERASED_NOTICE = "[Tool output erased to reclaim context. The call and its arguments are unchanged.]"

export type Target = {
  readonly messageID: SessionMessage.ID
  readonly callID: string
  readonly name: string
  readonly tokens: number
}

export type Plan = {
  readonly commit: boolean
  readonly targets: readonly Target[]
  readonly reclaim: number
  readonly scanned: number
}

export const isExempt = (name: string): boolean => EXEMPT_TOOLS.includes(name)

const estimateJson = (value: unknown, imagePatchPixels?: number): number =>
  Token.estimateStructured(value, imagePatchPixels)

export const outputTokens = (tool: SessionMessage.AssistantTool, imagePatchPixels?: number): number => {
  if (tool.state.status !== "completed") return 0
  if (tool.provider?.executed === true && tool.state.result !== undefined)
    return estimateJson(tool.state.result, imagePatchPixels)
  return estimateJson({ structured: tool.state.structured, content: tool.state.content }, imagePatchPixels)
}

export const plan = (messages: readonly SessionMessage.Message[], imagePatchPixels?: number): Plan => {
  const targets: Target[] = []
  let scanned = 0
  let reclaim = 0
  let turns = 0
  walk: for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (isRealUserTurn(message)) turns++
    if (turns < PROTECT_RECENT_TURNS) continue
    if (message.type === "compaction") break walk
    if (message.type !== "assistant") continue
    for (let position = message.content.length - 1; position >= 0; position--) {
      const part = message.content[position]!
      if (part.type !== "tool") continue
      if (part.state.status !== "completed") continue
      if (isExempt(part.name)) continue
      const tokens = outputTokens(part, imagePatchPixels)
      scanned += tokens
      if (scanned <= PROTECT_TOOL_OUTPUT_TOKENS) continue
      reclaim += tokens
      targets.push({ messageID: message.id, callID: part.id, name: part.name, tokens })
    }
  }
  return { commit: reclaim > MIN_RECLAIM_TOKENS, targets, reclaim, scanned }
}

export const erasedState = (state: SessionMessage.ToolStateCompleted): SessionMessage.ToolStateCompleted =>
  SessionMessage.ToolStateCompleted.make({
    status: "completed",
    input: state.input,
    attachments: state.attachments,
    content: [{ type: "text", text: ERASED_NOTICE }],
    outputPaths: state.outputPaths,
    structured: {},
    result: undefined,
  })

export const erase = (
  messages: readonly SessionMessage.Message[],
  applied: Plan,
  prunedAt: DateTime.Utc,
): readonly SessionMessage.Message[] => {
  if (!applied.commit || applied.targets.length === 0) return messages
  const byMessage = new Map<string, Set<string>>()
  for (const target of applied.targets) {
    const calls = byMessage.get(target.messageID) ?? new Set<string>()
    calls.add(target.callID)
    byMessage.set(target.messageID, calls)
  }
  return messages.map((message) => {
    if (message.type !== "assistant") return message
    const calls = byMessage.get(message.id)
    if (calls === undefined) return message
    return {
      ...message,
      content: message.content.map((part) => {
        if (part.type !== "tool" || !calls.has(part.id) || part.state.status !== "completed") return part
        return { ...part, state: erasedState(part.state), time: { ...part.time, pruned: prunedAt } }
      }),
    } satisfies SessionMessage.Assistant
  })
}
