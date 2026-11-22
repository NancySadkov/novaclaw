
import type { SessionMessage } from "../message"
import { lastRealUserIndex } from "../steer-provenance"
import { displayPath } from "../../util/path"
import type { SessionExecutionAttempt } from "../execution-attempt"

export const DOOM_LOOP_THRESHOLD = 3

export interface ToolCallRef {
  readonly name: string
  readonly input: string
  readonly sideEffect?: SessionExecutionAttempt.ToolSideEffect
}

const key = (call: ToolCallRef) => `${call.name}\x00${call.input}`

const actsOnTheWorld = (call: ToolCallRef) => call.sideEffect === "non-idempotent"

export function detectDoomLoop(
  calls: ReadonlyArray<ToolCallRef>,
  threshold: number = DOOM_LOOP_THRESHOLD,
): ToolCallRef | undefined {
  if (threshold < 2 || calls.length < threshold) return undefined
  const recent = calls.slice(-threshold)
  const first = recent[0]
  if (first === undefined) return undefined
  if (!recent.every((call) => key(call) === key(first))) return undefined
  if (actsOnTheWorld(first)) return undefined
  return first
}

export function redirectMessage(call: ToolCallRef, threshold: number = DOOM_LOOP_THRESHOLD): string {
  return (
    `You have called \`${call.name}\` with identical arguments ${threshold} times in a row with no change in ` +
    `result — this is a loop. Stop repeating it. Re-read the most recent output or error carefully, then either ` +
    `try a genuinely different approach (a different tool, command, or arguments) or ask the user a specific ` +
    `question. Do not call \`${call.name}\` with the same arguments again.`
  )
}


export const FAILURE_STREAK_THRESHOLD = 3

export interface FailedCallRef extends ToolCallRef {
  readonly failed: boolean
  readonly structured?: Readonly<Record<string, unknown>>
}

export interface FailureStreak {
  readonly name: string
  readonly target: string
  readonly count: number
}

const TARGET_FIELDS = ["command", "pattern", "path", "filePath", "filename", "query"] as const

export function patchTarget(value: string): string | undefined {
  const lines = value.split("\n").map((line) => line.trim())
  const official = lines
    .map((line) => /^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/.exec(line)?.[1]?.trim())
    .find((target) => target)
  if (official) return official
  return lines
    .map((line) => /^\+\+\+\s+(?!\/dev\/null$)(?:[ab]\/)?(.+)$/.exec(line)?.[1]?.trim())
    .find((target) => target)
}

export function toolTargetKey(name: string, input: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(input)
  } catch {
    return `${name}\x00${input.trim()}`
  }
  if (parsed !== null && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>
    if (typeof record["patchText"] === "string") {
      const target = patchTarget(record["patchText"])
      if (target) return `${name}\x00${target}`
    }
    for (const field of TARGET_FIELDS) {
      const value = record[field]
      if (typeof value === "string" && value.length > 0) {
        const target = field === "command" ? (value.split("\n")[0] ?? value).trim() : value.trim()
        return `${name}\x00${target}`
      }
    }
  }
  return `${name}\x00${input.trim()}`
}

export function detectFailureStreak(
  calls: ReadonlyArray<FailedCallRef>,
  threshold: number = FAILURE_STREAK_THRESHOLD,
): FailureStreak | undefined {
  if (threshold < 2 || calls.length < threshold) return undefined
  const newest = calls[calls.length - 1]!
  if (!newest.failed) return undefined
  const target = toolTargetKey(newest.name, newest.input)
  let count = 0
  for (let i = calls.length - 1; i >= 0; i--) {
    const call = calls[i]!
    if (!call.failed || toolTargetKey(call.name, call.input) !== target) break
    count++
  }
  if (count < threshold) return undefined
  return { name: newest.name, target: target.split("\x00").slice(1).join("\x00"), count }
}

export function failureStreakMessage(streak: FailureStreak): string {
  return (
    `The last ${streak.count} tool calls to the same target (\`${streak.name}\`${
      streak.target ? ` → ${displayPath(streak.target)}` : ""
    }) failed the same way. Stop repeating it — read the error, change your approach, or tell the user ` +
    `what's blocking you.`
  )
}

export const EMPTY_TURN_RECOVERY =
  "Your last turn ended with no reply and no tool call. If you meant to call a tool and it did not " +
  "run, issue it again now as a proper tool call. Otherwise finish with a short, verified summary."

export const EMPTY_TURN_DIAGNOSTIC =
  "The model produced two turns in a row with no reply and no tool call. This usually means the model " +
  "server is dropping tool calls emitted on the reasoning channel — enable a reasoning parser (e.g. " +
  "vLLM `--reasoning-parser`) or disable thinking for tool turns."

export const announcedToolButCalledNone = (context: readonly SessionMessage.Message[]): boolean => {
  let lastAssistant: SessionMessage.Assistant | undefined
  for (let i = context.length - 1; i >= 0; i--) {
    const message = context[i]!
    if (message.type === "assistant") {
      lastAssistant = message
      break
    }
  }
  if (!lastAssistant || lastAssistant.error !== undefined) return false
  if (lastAssistant.content.some((part) => part.type === "tool")) return false
  const text = lastAssistant.content
    .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim()
  if (text === "") return false
  if (text.endsWith(":")) return true
  const tail = text.slice(-160).toLowerCase()
  return /(?:^|[.!?]\s|\n)\s*(?:first,?\s+)?(?:let me|i'll|i will|i am going to|i'm going to|next,? i)\b[^.!?]*[.!?]?\s*$/.test(
    tail,
  )
}

export const ANNOUNCED_TOOL_RECOVERY =
  "Your last turn said what you were about to do but did not actually call a tool, so nothing ran. " +
  "Issue that tool call now as a real tool call — do not describe it, and do not restate the plan."

export const lastAssistantText = (context: readonly SessionMessage.Message[]): string => {
  for (let i = context.length - 1; i >= 0; i--) {
    const message = context[i]!
    if (message.type !== "assistant") continue
    return message.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n")
      .trim()
  }
  return ""
}

const innerToolName = (input: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(input)
    if (parsed === null || typeof parsed !== "object") return undefined
    const name = (parsed as Record<string, unknown>)["name"]
    return typeof name === "string" ? name : undefined
  } catch {
    return undefined
  }
}

export const toolCallsSinceLastUser = (
  context: readonly SessionMessage.Message[],
  sideEffects?: Readonly<Record<string, SessionExecutionAttempt.ToolSideEffect>>,
): FailedCallRef[] => {
  const lastUserIndex = lastRealUserIndex(context)
  const refs: FailedCallRef[] = []
  for (let i = lastUserIndex + 1; i < context.length; i++) {
    const message = context[i]!
    if (message.type !== "assistant") continue
    for (const part of message.content) {
      if (part.type !== "tool") continue
      const input = typeof part.state.input === "string" ? part.state.input : JSON.stringify(part.state.input)
      const sideEffect =
        sideEffects === undefined ? undefined : (sideEffects[innerToolName(input) ?? part.name] ?? sideEffects[part.name])
      refs.push({
        name: part.name,
        input,
        failed: part.state.status === "error",
        structured: "structured" in part.state ? part.state.structured : undefined,
        ...(sideEffect === undefined ? {} : { sideEffect }),
      })
    }
  }
  return refs
}

export const isEmptyAssistantTurn = (context: readonly SessionMessage.Message[]): boolean => {
  let lastAssistant: SessionMessage.Assistant | undefined
  for (let i = context.length - 1; i >= 0; i--) {
    const message = context[i]!
    if (message.type === "assistant") {
      lastAssistant = message
      break
    }
  }
  if (!lastAssistant || lastAssistant.error !== undefined) return false
  const hasText = lastAssistant.content.some((part) => part.type === "text" && part.text.trim() !== "")
  const hasTool = lastAssistant.content.some((part) => part.type === "tool")
  return !hasText && !hasTool
}
