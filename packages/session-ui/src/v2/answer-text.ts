import { stripAutomatedEcho } from "@novaclaw/core/session/steer-provenance"
import { answerStart } from "./turn-group"

export interface AnswerSource {
  readonly content?: readonly { readonly type: string; readonly text?: string }[]
  readonly acceptedExit?: { readonly result: string }
}

export const writtenAnswer = (message: AnswerSource): string =>
  (message.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => stripAutomatedEcho(part.text as string))
    .filter((text) => text.trim().length > 0)
    .join("\n")
    .trim()

export const answerText = (message: AnswerSource): string =>
  writtenAnswer(message) || (message.acceptedExit?.result ?? "").trim()

export const EXIT_PART = -1

export const exitOutcome = (message: AnswerSource): string | undefined => {
  if (message.acceptedExit === undefined) return undefined
  const content = (message.content ?? []).map((part) =>
    part.type === "text" ? { ...part, text: stripAutomatedEcho(part.text ?? "") } : part,
  )
  if (answerStart(content) < content.length) return undefined
  return message.acceptedExit.result.trim() || "Finished."
}
