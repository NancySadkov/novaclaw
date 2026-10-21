export * as ColleagueNote from "./colleague-note"


export type Turn = "ask" | "answer" | "announce"

export const replyNote = (input: {
  readonly from: string
  readonly turn: Turn
  readonly fromWorker?: boolean | undefined
  readonly group?: ReadonlyArray<string> | undefined
}): string =>
  input.fromWorker
    ? `\n\n[This came from ${input.from}, a task session started under you. It runs as you and reports to you; no separate reply tool is needed — use what it found and carry on. Do not forward this upward merely because it named a senior officer.]`
    : input.turn === "announce"
    ? `\n\n[${input.from} answered the group. You are being kept informed — nobody is waiting on ` +
      `you and no reply is expected. If you have something the others need, call the \`colleague\` tool ` +
      `with op "ask_group" and say it; otherwise carry on with your own work.]`
    : input.turn === "ask" && input.group !== undefined && input.group.length > 0
    ? `\n\n[This came from ${input.from} and went to all of you. To answer everyone, call the ` +
      `\`colleague\` tool with op "ask_group", colleagues ${JSON.stringify([input.from, ...input.group])}, ` +
      `and your answer as the message — it lands in each of their chats the way this landed in yours. ` +
      `Answer once; nobody is waiting on you.]`
    : input.turn === "ask"
    ? `\n\n[This came from ${input.from}, a colleague. To answer them, call the \`colleague\` tool with ` +
      `op "ask", colleague "${input.from}", and your answer as the message — it lands in their chat the ` +
      `way this landed in yours. Answer once; they are not waiting on you.]`
    : `\n\n[This is ${input.from}'s ANSWER to what you asked them. Nothing further is expected of you — ` +
      `use it and carry on. Only call the \`colleague\` tool again if you have a NEW question for them.]`

export const turnFor = (input: { readonly askedByRecipient: boolean }): Turn =>
  input.askedByRecipient ? "answer" : "ask"

export const rerouteNote = (addressedTo: string): string =>
  `\n\n[This was addressed to ${addressedTo}, who is outside the sender's chain of command, so it was ` +
  `routed to you instead — you are the next person in the chain. It is not yours to answer as if it were ` +
  `sent to you; act on it as this officer's superior would, or pass it on.]`

export const isReply = (turns: ReadonlyArray<Turn>): boolean => turns.includes("answer")

export const stripReplyNote = (text: string): string => {
  const at = text.lastIndexOf("\n\n[")
  if (at < 0) return text
  const tail = text.slice(at)
  if (!tail.trimEnd().endsWith("]") || !tail.includes("`colleague`")) return text
  return text.slice(0, at).trimEnd()
}

export const compose = (input: {
  readonly message: string
  readonly from: string
  readonly turn: Turn
  readonly group?: ReadonlyArray<string> | undefined
  readonly fromWorker?: boolean | undefined
  readonly routedFrom?: string | undefined
}): string =>
  `${input.message.trimEnd()}${input.routedFrom === undefined ? "" : rerouteNote(input.routedFrom)}${replyNote({ from: input.from, turn: input.turn, group: input.group, fromWorker: input.fromWorker })}`
