export * as Sentence from "./sentence"

const SENTENCE_END = /[.!?…]+["'”’)\]]*(?=\s)|\n/g
const ABBREVIATION = new Set([
  "mr",
  "mrs",
  "ms",
  "mx",
  "dr",
  "prof",
  "rev",
  "hon",
  "gen",
  "col",
  "lt",
  "sgt",
  "capt",
  "cmdr",
  "st",
  "mt",
  "jr",
  "sr",
  "vs",
  "etc",
  "no",
  "nos",
  "vol",
  "fig",
  "pp",
  "ed",
  "eds",
  "approx",
  "inc",
  "ltd",
  "co",
  "corp",
  "e.g",
  "i.e",
  "a.m",
  "p.m",
  "u.s",
  "u.k",
  "ph.d",
])

const wordBefore = (text: string, at: number): string =>
  /([\p{L}\p{N}.&'’’]+)$/u.exec(text.slice(Math.max(0, at - 48), at))?.[1] ?? ""

const endsSentence = (text: string, match: RegExpExecArray): boolean => {
  const marks = match[0]
  if (!marks.startsWith(".")) return true
  const word = wordBefore(text, match.index)
  if (ABBREVIATION.has(word.toLowerCase())) return false
  if (/^\p{Lu}$/u.test(word)) return false
  const next = /\S/u.exec(text.slice(match.index + marks.length))?.[0]
  return next === undefined || !/\p{Ll}/u.test(next)
}

const FENCE = "```"

const insideFence = (text: string, offset: number): boolean => (text.slice(0, offset).split(FENCE).length - 1) % 2 === 1

export const hasWords = (text: string): boolean =>
  /[\p{L}\p{N}]/u.test(text.replace(/```[\s\S]*?(?:```|$)/g, " "))

export const ends = (text: string, from = 0): readonly number[] => {
  const found: number[] = []
  SENTENCE_END.lastIndex = from
  for (let match = SENTENCE_END.exec(text); match !== null; match = SENTENCE_END.exec(text)) {
    const end = match.index + match[0].length
    if (insideFence(text, end)) continue
    if (!endsSentence(text, match)) continue
    found.push(end)
  }
  return found
}

export const split = (text: string): readonly string[] => {
  const pieces: string[] = []
  let start = 0
  for (const end of [...ends(text), text.length]) {
    const piece = text.slice(start, end).trim()
    if (end > start && hasWords(piece)) pieces.push(piece)
    start = end
  }
  return pieces
}
