import type { SessionMessage, SessionMessageAssistant, SessionMessageAssistantTool } from "@novaclaw/sdk/v2"
import { isSteerText, readerText } from "@novaclaw/core/session/steer-provenance"
import {
  FELT_PART_PREFIX,
  VISCERAL_TOOL,
  isFelt,
  isNotice,
  isOutage,
  isVisceralPart,
  visceralNamesIn,
  visceralOfCall,
} from "@novaclaw/core/session/notice"
import { answerStart } from "./turn-group"

export interface AssistantFragment {
  readonly key: string
  readonly message: SessionMessageAssistant
  readonly content: SessionMessageAssistant["content"]
  chrome: boolean
  receipt: boolean
  lead: boolean
}

export const REASON_STEP = "reason"
export const NUDGE_STEP = "nudge"
export const FEEL_STEP = "feel"
export const CONTEXT_STEP = "context"
export const COMPACTION_STEP = "compaction"

export type RunEntry =
  | { readonly kind: "fragment"; readonly key: string; readonly fragment: AssistantFragment }
  | { readonly kind: "message"; readonly key: string; readonly message: SessionMessage }

export type ToolRun = {
  readonly kind: "tools"
  readonly key: string
  readonly entries: RunEntry[]
  readonly fragments: AssistantFragment[]
  readonly tools: SessionMessageAssistantTool[]
  readonly steps: string[]
}

export type TranscriptRow =
  | ToolRun
  | { readonly kind: "assistant"; readonly key: string; readonly fragment: AssistantFragment }
  | { readonly kind: "message"; readonly key: string; readonly message: SessionMessage }

export function partSteps(part: SessionMessageAssistant["content"][number]): string[] {
  if (part.type === "tool") {
    const visceral = visceralOfCall(part.id)
    if (visceral !== undefined) return [visceral]
    if (part.name !== VISCERAL_TOOL) return [part.name]
    const written = (part.state as { readonly input?: { readonly written?: unknown } }).input?.written
    const named = typeof written === "string" ? visceralNamesIn(written) : []
    return named.length > 0 ? named : [part.name]
  }
  if (part.type !== "reasoning" || !readerText(part.text).trim()) return []
  if (isVisceralPart(part.id)) return visceralNamesIn(part.text)
  return [part.id.startsWith(FELT_PART_PREFIX) ? FEEL_STEP : REASON_STEP]
}

export const messageStep = (message: SessionMessage): string | undefined => {
  if (message.type === "system") return CONTEXT_STEP
  if (message.type === "compaction" || message.type === "compaction-status") return COMPACTION_STEP
  if (message.type === "user") return isNotice(message.id) || isSteerText(message.text) ? NUDGE_STEP : undefined
  if (message.type !== "synthetic") return undefined
  if (isFelt(message.id)) return FEEL_STEP
  return isNotice(message.id) || isOutage(message.id) || isSteerText(message.text) ? NUDGE_STEP : undefined
}

export function firstStepPartID(content: SessionMessageAssistant["content"]): string | undefined {
  return content.find((part) => partSteps(part).length > 0)?.id
}

export function groupToolRuns(messages: readonly SessionMessage[], workOnlyID?: string): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  let run: ToolRun | undefined
  let lead: AssistantFragment | undefined
  const flushLead = () => {
    if (lead === undefined) return
    rows.push({ kind: "assistant", key: lead.key, fragment: lead })
    lead = undefined
  }
  const openRun = (key: string) => {
    if (run) return run
    run = { kind: "tools", key: `g:${key}`, entries: [], fragments: [], tools: [], steps: [] }
    rows.push(run)
    if (lead) {
      lead.lead = true
      run.entries.push({ kind: "fragment", key: lead.key, fragment: lead })
      run.fragments.push(lead)
      lead = undefined
    }
    return run
  }
  for (const message of messages) {
    if (message.type !== "assistant") {
      const step = messageStep(message)
      if (step === undefined) {
        flushLead()
        run = undefined
        rows.push({ kind: "message", key: message.id, message })
        continue
      }
      const open = openRun(message.id)
      open.entries.push({ kind: "message", key: message.id, message })
      open.steps.push(step)
      continue
    }
    const workOnly = message.id === workOnlyID
    const content = workOnly
      ? message.content.slice(
          0,
          answerStart(
            message.content.map((part) =>
              part.type === "text" ? { ...part, text: readerText(part.text) } : part,
            ),
          ),
        )
      : message.content
    const fragments: Array<{ fragment: AssistantFragment; work: boolean }> = []
    for (const part of content) {
      if (part.type === "reasoning" && partSteps(part).length === 0) continue
      if (part.type === "text" && !readerText(part.text).trim()) continue
      const work = part.type !== "text"
      const last = fragments.at(-1)
      if (last?.work === work) {
        last.fragment.content.push(part)
        continue
      }
      fragments.push({
        work,
        fragment: {
          key: `${message.id}:${part.id}`,
          message,
          content: [part],
          chrome: false,
          receipt: false,
          lead: false,
        },
      })
    }
    const hasFault = !workOnly && (message.error !== undefined || message.finish === "broken")
    let chrome = hasFault ? fragments.at(-1) : fragments.findLast((fragment) => !fragment.work)
    if ((hasFault && chrome?.work) || (!fragments.length && (message.timing || !message.time.completed || hasFault))) {
      chrome = {
        work: false,
        fragment: {
          key: `${message.id}:receipt`,
          message,
          content: [],
          chrome: false,
          receipt: false,
          lead: false,
        },
      }
      fragments.push(chrome)
    }
    if (chrome) {
      chrome.fragment.chrome = !workOnly
      chrome.fragment.receipt = true
    }
    for (const { fragment, work } of fragments) {
      if (!work) {
        flushLead()
        run = undefined
        lead = fragment
        continue
      }
      const open = openRun(`${message.id}:${fragment.content[0]!.id}`)
      open.entries.push({ kind: "fragment", key: fragment.key, fragment })
      open.fragments.push(fragment)
      for (const part of fragment.content) {
        open.steps.push(...partSteps(part))
        if (part.type === "tool") open.tools.push(part)
      }
    }
    if (message.acceptedExit) run = undefined
    flushLead()
  }
  return rows
}

export type StepLabel = (step: string) => string

const defaultLabel: StepLabel = (step) => step.charAt(0).toUpperCase() + step.slice(1).replaceAll("_", " ")

export function toolRunSummary(steps: readonly string[], label: StepLabel = defaultLabel): string {
  const counts = new Map<string, number>()
  for (const step of steps) counts.set(step, (counts.get(step) ?? 0) + 1)
  return [...counts]
    .map(([step, count]) => (count > 1 ? `${label(step)} ${count}x` : label(step)))
    .join(", ")
}

export type RevealText = (messageID: string, part: number, text: string) => string

export function toolRunLead(run: ToolRun, reveal?: RevealText): string | undefined {
  const lead = run.fragments.find((fragment) => fragment.lead)
  if (lead === undefined) return undefined
  return singleLine(
    lead.content
      .map((part) => {
        if (part.type !== "text") return ""
        const written = readerText(part.text)
        return reveal === undefined ? written : reveal(lead.message.id, lead.message.content.indexOf(part), written)
      })
      .filter((text) => text.trim().length > 0)
      .join(" "),
  )
}

function singleLine(text: string): string | undefined {
  const line = text
    .split("\n")
    .map((row) => row.replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, ""))
    .join(" ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
  return line.length > 0 ? line : undefined
}
