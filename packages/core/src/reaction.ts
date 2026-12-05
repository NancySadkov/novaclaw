export * as Reaction from "./reaction"

import { stripAutomatedEcho, stripSteerProvenance } from "./session/steer-provenance"
import { fill } from "./template/variables"

export const LIKE = "👍"
export const EMOJI_MAX_CHARS = 16
const NOTE_MARK = "[Your operator reacted]"
const EXCERPT_CHARS = 280

export type By = "agent" | "owner"

export interface Entry {
  readonly emoji: string
  readonly by: By
}

export const isEmoji = (text: string): boolean => {
  const value = text.trim()
  if (value === "" || value.length > EMOJI_MAX_CHARS) return false
  if (/^[#*0-9]️?⃣$/u.test(value)) return true
  if (/[\p{L}\p{N}]/u.test(value.replace(/\p{Extended_Pictographic}/gu, ""))) return false
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(value)
}

export const toggle = (reactions: readonly Entry[] | undefined, entry: Entry): readonly Entry[] => {
  const current = reactions ?? []
  const present = current.some((item) => item.by === entry.by && item.emoji === entry.emoji)
  return present
    ? current.filter((item) => !(item.by === entry.by && item.emoji === entry.emoji))
    : [...current.filter((item) => item.by !== entry.by), entry]
}

export const has = (reactions: readonly Entry[] | undefined, entry: Entry): boolean =>
  (reactions ?? []).some((item) => item.by === entry.by && item.emoji === entry.emoji)

const excerpt = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= EXCERPT_CHARS ? flat : `${flat.slice(0, EXCERPT_CHARS)}…`
}

export const replyText = (message: {
  readonly content: readonly { readonly type: string; readonly text?: string }[]
  readonly acceptedExit?: { readonly result: string }
}): string => {
  const written = message.content
    .flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [stripAutomatedEcho(part.text)] : []))
    .join(" ")
    .trim()
  return written || (message.acceptedExit?.result ?? "").trim()
}

export const likeNote = (reply: string): string =>
  `${NOTE_MARK} ${LIKE} Your operator liked your message: “${excerpt(reply)}”. ` +
  `This is for your information only and asks for nothing. Respond only if you really, really feel like it; ` +
  `otherwise end your turn with no text at all: not even a line saying that no answer is needed, since anything you write is shown and spoken to your operator.`

export const isLikeNote = (text: string): boolean => stripSteerProvenance(stripAutomatedEcho(text)).startsWith(NOTE_MARK)

const SPOKEN_PHRASES: readonly (readonly [string, string])[] = [
  [NOTE_MARK, "[#<OPERATOR_NAME> reacted]"],
  [`${LIKE} Your operator liked your message: “`, `${LIKE} #<OPERATOR_NAME> liked your message: “`],
  ["since anything you write is shown and spoken to your operator.", "since anything you write is shown and spoken to #<OPERATOR_NAME>."],
]

export const spokenTo = (text: string, operatorName: string): string => {
  if (!isLikeNote(text)) return text
  let spoken = text
  for (const [stored, named] of SPOKEN_PHRASES) spoken = spoken.replace(stored, fill(named, { OPERATOR_NAME: operatorName }))
  return spoken
}

export const answersLikeNote = (
  context: readonly { readonly type: string; readonly text?: unknown }[],
): boolean => {
  for (let index = context.length - 1; index >= 0; index--) {
    const message = context[index]!
    if (message.type !== "user") continue
    return typeof message.text === "string" && isLikeNote(message.text)
  }
  return false
}
