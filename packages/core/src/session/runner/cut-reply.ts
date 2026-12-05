export * as CutReply from "./cut-reply"

const FINISHED = /[.!?…:;)\]"'”’*_~`]$|\p{Extended_Pictographic}️?$/u

export const midSentence = (tail: string): boolean => {
  const written = tail.trimEnd()
  return written !== "" && !FINISHED.test(written)
}
