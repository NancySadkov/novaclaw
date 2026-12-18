export * as CutReply from "./cut-reply"

import { isSteerText } from "../steer-provenance"

const FINISHED = /[.!?…:;)\]"'”’*_~`]$|\p{Extended_Pictographic}️?$/u

export const midSentence = (tail: string): boolean => {
  const written = tail.trimEnd()
  return written !== "" && !FINISHED.test(written)
}

interface Said {
  readonly type: string
  readonly text?: string
  readonly finish?: unknown
  readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>
}

export const abandoned = (context: ReadonlyArray<Said>, tailChars: number): string | undefined => {
  const last = context.findLast(
    (message) => (message.type === "user" && !isSteerText(message.text ?? "")) || message.type === "assistant",
  )
  if (last?.type !== "assistant" || last.finish !== undefined) return undefined
  const parts = last.content ?? []
  const final = parts.at(-1)
  if (final?.type !== "text" || final.text === undefined) return undefined
  const tail = final.text.slice(-tailChars)
  return midSentence(tail) ? tail : undefined
}
