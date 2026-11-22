export * as FinishAudit from "./finish-audit"

import type { LLMRequest } from "@novaclaw/llm"
import { SessionMessage } from "../message"
import { PostfixPrompt } from "./postfix-prompt"

export const CONTINUE_NUDGE =
  "Your exit request was reviewed and the requested work is not finished. Continue now with one concrete " +
  "next action. Use tools when needed, and do not stop at a plan or progress note."

export const UNREVIEWED =
  "Your exit request could not be reviewed: the reviewer returned no usable verdict, so the session did not " +
  "end. If anything in the goal remains, continue with it now; if it is all done, call exit again."

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text)

export interface ExitRequest {
  readonly messageID: SessionMessage.ID
  readonly result: string
}

export const exitRequest = (context: readonly SessionMessage.Message[]): ExitRequest | undefined => {
  const assistant = context.findLast((message): message is SessionMessage.Assistant => message.type === "assistant")
  if (!assistant) return undefined
  for (let i = assistant.content.length - 1; i >= 0; i--) {
    const part = assistant.content[i]!
    if (part.type !== "tool" || part.name !== "exit" || part.state.status !== "completed") continue
    const raw = part.state.input
    let input: unknown = raw
    if (typeof raw === "string") {
      try {
        input = JSON.parse(raw)
      } catch {
        input = undefined
      }
    }
    const result =
      typeof input === "object" && input !== null && "result" in input && typeof input.result === "string"
        ? input.result
        : ""
    return { messageID: assistant.id, result }
  }
  return undefined
}

export const REVIEW_MAX_TOKENS = 512

export const REVIEW_MARKER = "This is a review of your exit request"

const REVIEW_FRAME =
  `${REVIEW_MARKER}, not a turn of work. No tools can be called now and any tool call ` +
  "is ignored: checking the work with tools is your superior's job. Judge only from the work and tool " +
  "results already shown above whether the exit was meant and its result is satisfactory, or whether exit " +
  "was called by mistake or too early."

const REVIEW_VERDICT =
  "Reply in plain text. Answer YES or NO on your last line and nothing after it. YES means every material " +
  "part is done and the work above shows it; NO means work remains, the evidence above does not show it " +
  "done, or completion is uncertain."

export const prompt = (request: ExitRequest, goal?: string): string => {
  const durable = goal?.trim()
  const exits = `You have requested exit with this result: ${clip(request.result, 500) || "(empty result)"}`
  return durable
    ? [
        REVIEW_FRAME,
        "Decide whether your durable goal is fully achieved.",
        `Your durable goal: ${clip(durable, 1000)}`,
        exits,
        REVIEW_VERDICT,
      ].join("\n\n")
    : [REVIEW_FRAME, "Decide whether the assigned work shown above is actually complete.", exits, REVIEW_VERDICT].join(
        "\n\n",
      )
}

export const reviewRequest = (input: {
  readonly prefix: LLMRequest
  readonly request: ExitRequest
  readonly goal?: string
}): LLMRequest =>
  PostfixPrompt.append(input.prefix, prompt(input.request, input.goal), {
    maxTokens: REVIEW_MAX_TOKENS,
    disableTools: true,
  })

export type Verdict = "yes" | "no" | "unknown"

export const verdictOf = (reply: string): "yes" | "no" | "empty" | "unparsed" => {
  const trimmed = reply.trim()
  if (!trimmed) return "empty"
  const head = trimmed.slice(0, 40).toLowerCase()
  if (/^\W*no\b/.test(head)) return "no"
  if (/^\W*yes\b/.test(head)) return "yes"
  const lines = trimmed.split(/\r?\n/)
  const last = (lines[lines.length - 1] ?? "").trim().toLowerCase()
  if (/^\W*no\b/.test(last)) return "no"
  if (/^\W*yes\b/.test(last)) return "yes"
  return "unparsed"
}

export const verdict = (reply: string): Verdict => {
  const parsed = verdictOf(reply)
  return parsed === "yes" || parsed === "no" ? parsed : "unknown"
}

export const reason = (reply: string): string => verdictOf(reply)
