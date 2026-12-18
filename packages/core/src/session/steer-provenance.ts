export const STEER_PROVENANCE_PREFIX = "[Automated NovaClaw check — not a message from your operator.] "

export const applySteerProvenance = (text: string) =>
  text.startsWith(STEER_PROVENANCE_PREFIX) ? text : STEER_PROVENANCE_PREFIX + text

export const isSteerText = (text: string) => text.startsWith(STEER_PROVENANCE_PREFIX)

export const stripSteerProvenance = (text: string) =>
  text.startsWith(STEER_PROVENANCE_PREFIX) ? text.slice(STEER_PROVENANCE_PREFIX.length) : text


export const HARNESS_NOTICE_PREFIX = "[NovaClaw harness note — not a message from your operator.] "

export const applyHarnessProvenance = (text: string) =>
  isSteerText(text) || isHarnessNoticeText(text) ? text : HARNESS_NOTICE_PREFIX + text

export const isHarnessNoticeText = (text: string) => text.startsWith(HARNESS_NOTICE_PREFIX)

export const AUTOMATED_PREFIXES: readonly string[] = [STEER_PROVENANCE_PREFIX, HARNESS_NOTICE_PREFIX]

const SPOKEN_PREFIXES: readonly (readonly [string, string])[] = [
  [STEER_PROVENANCE_PREFIX, "[Automated NovaClaw check — not a message from #<OPERATOR_NAME>.] "],
  [HARNESS_NOTICE_PREFIX, "[NovaClaw harness note — not a message from #<OPERATOR_NAME>.] "],
]

export const isSpokenAutomated = (text: string): boolean =>
  /^\[(?:Automated NovaClaw check|NovaClaw harness note) — not a message from [^\]\r\n]{1,80}\.\] /.test(text)

export const spokenTo = (text: string, operatorName: string): string => {
  for (const [stored, spoken] of SPOKEN_PREFIXES)
    if (text.startsWith(stored)) return spoken.replace("#<OPERATOR_NAME>", operatorName) + text.slice(stored.length)
  return text
}

export const stripHarnessProvenance = (text: string) =>
  isHarnessNoticeText(text) ? text.slice(HARNESS_NOTICE_PREFIX.length) : text

export { readerText, stripAutomatedEcho } from "./automated-echo"


import type { SessionMessage } from "./message"

export const isRealUserTurn = (message: SessionMessage.Message): message is SessionMessage.User =>
  message.type === "user" && !isSteerText(message.text)

export const isTaskRequest = (
  message: SessionMessage.Message,
): message is SessionMessage.User | SessionMessage.Colleague =>
  isRealUserTurn(message) || (message.type === "colleague" && message.turn === "ask")

export const isPeerTurn = (message: SessionMessage.Message): boolean => {
  if (message.type === "colleague") return true
  if (message.type !== "user") return false
  const origin = (message as { origin?: { via?: string; relation?: string } }).origin
  return origin?.via === "agent" && origin.relation === "peer"
}

export interface RealUserTurn {
  readonly index: number
  readonly text: string
}

const locate = (context: readonly SessionMessage.Message[], index: number): RealUserTurn | undefined => {
  const message = context[index]
  if (message === undefined || !isRealUserTurn(message)) return undefined
  const text = message.text.trim()
  return text.length > 0 ? { index, text } : undefined
}

export const lastRealUserTurn = (context: readonly SessionMessage.Message[]): RealUserTurn | undefined => {
  for (let i = context.length - 1; i >= 0; i--) {
    const found = locate(context, i)
    if (found !== undefined) return found
  }
  return undefined
}

export const firstRealUserTurn = (context: readonly SessionMessage.Message[]): RealUserTurn | undefined => {
  for (let i = 0; i < context.length; i++) {
    const found = locate(context, i)
    if (found !== undefined) return found
  }
  return undefined
}

export const lastRealUserText = (context: readonly SessionMessage.Message[]): string | undefined =>
  lastRealUserTurn(context)?.text

export const firstRealUserText = (context: readonly SessionMessage.Message[]): string | undefined =>
  firstRealUserTurn(context)?.text

export const lastRealUserIndex = (context: readonly SessionMessage.Message[]): number => {
  for (let i = context.length - 1; i >= 0; i--) if (isRealUserTurn(context[i]!)) return i
  return -1
}
