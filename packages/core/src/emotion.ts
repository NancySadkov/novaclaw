export * as Emotion from "./emotion"

import { NEUTRAL, STATES, byId, felt, named, neutral, type Family, type Kind, type State } from "./emotion/catalog"

export { NEUTRAL, STATES, byId, felt, named, neutral }
export type { Family, Kind, State }

type Affect = readonly [valence: number, arousal: number]

const WORD_AFFECT: Readonly<Record<string, Affect>> = {
  neutral: [0, 0],
  calm: [0.3, -0.6],
  serene: [0.5, -0.7],
  relaxed: [0.5, -0.6],
  content: [0.6, -0.3],
  satisfied: [0.6, -0.1],
  relieved: [0.5, -0.3],
  mundane: [0, -0.3],
  flat: [0, -0.4],
  bored: [-0.3, -0.7],
  tired: [-0.2, -0.8],
  happy: [0.8, 0.4],
  joyful: [0.85, 0.5],
  cheerful: [0.8, 0.5],
  delighted: [0.9, 0.6],
  pleased: [0.7, 0.2],
  amused: [0.7, 0.5],
  playful: [0.7, 0.6],
  proud: [0.7, 0.4],
  grateful: [0.75, 0.1],
  hopeful: [0.6, 0.2],
  optimistic: [0.65, 0.25],
  confident: [0.6, 0.3],
  excited: [0.75, 0.9],
  enthusiastic: [0.8, 0.8],
  eager: [0.65, 0.7],
  thrilled: [0.9, 0.9],
  energetic: [0.6, 0.85],
  tender: [0.65, -0.35],
  warm: [0.7, -0.2],
  friendly: [0.7, 0.1],
  affectionate: [0.75, -0.2],
  caring: [0.65, -0.25],
  loving: [0.85, -0.1],
  compassionate: [0.5, -0.3],
  sympathetic: [0.3, -0.3],
  reassuring: [0.55, -0.35],
  encouraging: [0.65, 0.2],
  supportive: [0.6, -0.1],
  contemplative: [0.1, -0.5],
  thoughtful: [0.15, -0.45],
  reflective: [0.1, -0.5],
  pensive: [-0.1, -0.5],
  curious: [0.4, 0.3],
  interested: [0.45, 0.25],
  focused: [0.2, 0.1],
  attentive: [0.3, 0.1],
  helpful: [0.5, 0.05],
  informative: [0.2, -0.1],
  analytical: [0.1, -0.2],
  professional: [0.15, -0.15],
  surprised: [0.2, 0.85],
  astonished: [0.25, 0.9],
  amazed: [0.6, 0.85],
  shocked: [-0.3, 0.9],
  confused: [-0.25, 0.3],
  puzzled: [-0.15, 0.25],
  uncertain: [-0.25, 0.2],
  hesitant: [-0.2, 0.15],
  nervous: [-0.5, 0.6],
  anxious: [-0.6, 0.65],
  worried: [-0.55, 0.45],
  concerned: [-0.4, 0.3],
  cautious: [-0.15, 0.2],
  afraid: [-0.75, 0.75],
  scared: [-0.75, 0.8],
  fearful: [-0.75, 0.75],
  sad: [-0.7, -0.5],
  sorrowful: [-0.8, -0.5],
  melancholic: [-0.5, -0.6],
  gloomy: [-0.6, -0.55],
  disappointed: [-0.6, -0.3],
  regretful: [-0.55, -0.35],
  apologetic: [-0.4, -0.25],
  sorry: [-0.45, -0.25],
  lonely: [-0.65, -0.5],
  hurt: [-0.7, -0.1],
  stern: [-0.3, 0.2],
  serious: [-0.1, 0.05],
  firm: [-0.15, 0.25],
  determined: [0.2, 0.55],
  resolute: [0.15, 0.45],
  urgent: [-0.2, 0.75],
  impatient: [-0.45, 0.55],
  annoyed: [-0.55, 0.45],
  irritated: [-0.6, 0.5],
  frustrated: [-0.65, 0.55],
  angry: [-0.8, 0.8],
  furious: [-0.9, 0.95],
  disgusted: [-0.75, 0.35],
  contemptuous: [-0.65, 0.3],
  sarcastic: [-0.3, 0.3],
  skeptical: [-0.3, 0.1],
  defensive: [-0.4, 0.4],
  embarrassed: [-0.45, 0.35],
  ashamed: [-0.6, 0.1],
}

const WORD_ALIAS: Readonly<Record<string, string>> = {
  joy: "joyful",
  happiness: "happy",
  cheer: "cheerful",
  delight: "delighted",
  amusement: "amused",
  pride: "proud",
  gratitude: "grateful",
  thankful: "grateful",
  hope: "hopeful",
  optimism: "optimistic",
  confidence: "confident",
  excitement: "excited",
  enthusiasm: "enthusiastic",
  eagerness: "eager",
  tenderness: "tender",
  warmth: "warm",
  affection: "affectionate",
  love: "loving",
  compassion: "compassionate",
  empathy: "compassionate",
  empathetic: "compassionate",
  sympathy: "sympathetic",
  reassurance: "reassuring",
  encouragement: "encouraging",
  contemplation: "contemplative",
  reflection: "reflective",
  curiosity: "curious",
  interest: "interested",
  focus: "focused",
  surprise: "surprised",
  astonishment: "astonished",
  amazement: "amazed",
  shock: "shocked",
  confusion: "confused",
  uncertainty: "uncertain",
  hesitation: "hesitant",
  nervousness: "nervous",
  anxiety: "anxious",
  worry: "worried",
  concern: "concerned",
  caution: "cautious",
  fear: "afraid",
  frightened: "afraid",
  sadness: "sad",
  sorrow: "sorrowful",
  melancholy: "melancholic",
  disappointment: "disappointed",
  regret: "regretful",
  apology: "apologetic",
  loneliness: "lonely",
  sternness: "stern",
  seriousness: "serious",
  determination: "determined",
  urgency: "urgent",
  impatience: "impatient",
  annoyance: "annoyed",
  irritation: "irritated",
  frustration: "frustrated",
  anger: "angry",
  mad: "angry",
  rage: "furious",
  disgust: "disgusted",
  contempt: "contemptuous",
  sarcasm: "sarcastic",
  skepticism: "skeptical",
  embarrassment: "embarrassed",
  shame: "ashamed",
  calmness: "calm",
  relief: "relieved",
  contentment: "content",
  satisfaction: "satisfied",
  boredom: "bored",
  matter: "mundane",
  plain: "mundane",
  indifferent: "mundane",
  neutrality: "neutral",
}

const phraseOf = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[`*_"'“”‘’\[\]()<>.,:;!?]/g, " ")
    .trim()
    .replace(/\s+/g, " ")

const closestFelt = (valence: number, arousal: number): State => {
  let best = neutral
  let bestDistance = Number.POSITIVE_INFINITY
  for (const candidate of felt) {
    if (candidate.kind !== "feeling") continue
    const distance = Math.hypot(candidate.valence - valence, candidate.arousal - arousal)
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }
  return best
}

export const resolve = (raw: string): State | undefined => {
  const phrase = phraseOf(raw)
  if (phrase === "") return undefined
  const whole = named(phrase)
  if (whole !== undefined) return whole
  const first = phrase.split(" ")[0]!
  const direct = named(first)
  if (direct !== undefined) return direct
  const word = WORD_ALIAS[first] ?? first
  const aliased = named(word)
  if (aliased !== undefined) return aliased
  const affect = WORD_AFFECT[word]
  return affect === undefined ? undefined : closestFelt(affect[0], (affect[1] + 1) / 2)
}

const TEMPERATURE_SPAN = 0.5
const TEMPERATURE_FLOOR = 0.2
const TEMPERATURE_CEILING = 1.2
const TOOL_TEMPERATURE_CEILING = 0.9
const RESTLESS_DRIVE = 0.6
export const CALM_TEMPERATURE = 0.7

const FAMILY_DRIVE: Readonly<Record<Family, number>> = {
  anger: 0.8,
  excitement: 0.6,
  surprise: 0.4,
  joy: 0.3,
  tenderness: 0,
  neutral: 0,
  disgust: -0.1,
  sadness: -0.2,
  thought: -0.3,
  resolve: -0.5,
  fear: -0.6,
}

export const drive = (state: State): number =>
  state.family === "neutral" && state.valence < 0 && state.arousal < 0.2 ? RESTLESS_DRIVE : FAMILY_DRIVE[state.family]

const clamp = (value: number, low: number, high: number) => (value < low ? low : value > high ? high : value)

export const temperature = (
  state: State,
  options: { readonly calm?: number; readonly toolsPresent?: boolean } = {},
): number => {
  const calm = options.calm ?? CALM_TEMPERATURE
  const moved = calm + TEMPERATURE_SPAN * drive(state) * (0.5 + 0.5 * state.arousal)
  const ceiling = options.toolsPresent === true ? Math.max(calm, TOOL_TEMPERATURE_CEILING) : TEMPERATURE_CEILING
  return Math.round(clamp(moved, TEMPERATURE_FLOOR, Math.min(TEMPERATURE_CEILING, ceiling)) * 1000) / 1000
}

const SENTENCE_END = /[.!?…]+["'”’)\]]*(?=\s)|\n/g
// A word that carries a period without ending the sentence: titles, ordinary abbreviations and the
// dotted forms. "Mr. and Mrs. Dursley" is one sentence, and so is "See e.g. the notes".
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

/** The word a period closes: letters, digits, dots, ampersands and apostrophes ("Mr", "e.g", "J", "U.S", "Mungo's"). */
const wordBefore = (text: string, at: number): string =>
  /([\p{L}\p{N}.&'’’]+)$/u.exec(text.slice(Math.max(0, at - 48), at))?.[1] ?? ""

/**
 * Whether a punctuation run ends the sentence or only decorates a word.
 *
 * A period inside a word ("object.field", "3.5") never reaches here: the pattern already asks for
 * whitespace after it. What is left is the period that is followed by a space yet closes a title,
 * an initial or an abbreviation ("Mr. and Mrs. Dursley", "J. K. Rowling", "See e.g. the notes"), and a
 * period whose next word starts in lowercase, which no sentence does.
 */
const endsSentence = (text: string, match: RegExpExecArray): boolean => {
  const marks = match[0]
  if (!marks.startsWith(".")) return true // "!", "?" and "…" end it, quotes or not
  const word = wordBefore(text, match.index)
  if (ABBREVIATION.has(word.toLowerCase())) return false
  if (/^\p{Lu}$/u.test(word)) return false // an initial: "J. K. Rowling"
  const next = /\S/u.exec(text.slice(match.index + marks.length))?.[0]
  return next === undefined || !/\p{Ll}/u.test(next)
}

const FENCE = "```"
const SENTENCE_LIMIT = 16
const SENTENCE_LIMIT_CHARS = 400

const insideFence = (text: string, offset: number): boolean => (text.slice(0, offset).split(FENCE).length - 1) % 2 === 1

export const hasWords = (text: string): boolean =>
  /[\p{L}\p{N}]/u.test(text.replace(/```[\s\S]*?(?:```|$)/g, " "))

export const sentenceEnds = (text: string, from = 0): readonly number[] => {
  const ends: number[] = []
  SENTENCE_END.lastIndex = from
  for (let match = SENTENCE_END.exec(text); match !== null; match = SENTENCE_END.exec(text)) {
    const end = match.index + match[0].length
    if (insideFence(text, end)) continue
    if (!endsSentence(text, match)) continue
    ends.push(end)
  }
  return ends
}

export const sentences = (text: string): readonly string[] => {
  const pieces: string[] = []
  let start = 0
  for (const end of [...sentenceEnds(text), text.length]) {
    const piece = text.slice(start, end).trim()
    if (end > start && hasWords(piece)) pieces.push(piece)
    start = end
  }
  return pieces
}

export interface SentenceEmotion {
  readonly text: string
  readonly emotion: string
}

export const judged = (reply: string): readonly string[] => sentences(reply).slice(0, SENTENCE_LIMIT)

const ASKED_BY = "This is a question from the harness about your own words, not a message from the user."

export const VOCABULARY = felt.map((state) => state.name).join(", ")

const numbered = (asked: readonly string[]) =>
  asked.map((sentence, index) => `${index + 1}. ${sentence.slice(0, SENTENCE_LIMIT_CHARS)}`).join("\n")

const ONE_LINE_EACH = `Answer with one line per sentence, as "number: state", and nothing else.`

export const sentencesPrompt = (asked: readonly string[]): string =>
  `${ASKED_BY} They are numbered below.\n\n${numbered(asked)}\n\n` +
  `For each numbered sentence, name the one state from this list that you were in while writing it: ${VOCABULARY}. ` +
  `Read each sentence in the light of everything above it, since that is what gives it its meaning, ` +
  `but name the state of that one sentence. ${ONE_LINE_EACH}`

export const feltPrompt = (channel: "thinking" | "speaking", asked: readonly string[]): string =>
  `${ASKED_BY} These are sentences ${channel === "thinking" ? "of your private thinking" : "of your reply"}, numbered below.\n\n` +
  `${numbered(asked)}\n\n` +
  `For each numbered sentence, name the one state from this list that you were in while writing it: ${VOCABULARY}. ` +
  ONE_LINE_EACH

export const lastSentencePrompt = (lastSentence: string): string =>
  `${ASKED_BY}\n\n` +
  `The last sentence in this conversation is: "${lastSentence.slice(0, SENTENCE_LIMIT_CHARS)}"\n\n` +
  `Pick the one state from this list that most closely matches the feeling of that sentence: ${VOCABULARY}.\n\n` +
  `Answer with exactly one state, written as it is in the list, and nothing else. Do not think and do not explain.`

const LONGEST_NAME_WORDS = 3
const FELT_IDS = new Set(felt.map((state) => state.id))
const FELT_BY_NAME: ReadonlyMap<string, State> = new Map(felt.map((state) => [phraseOf(state.name), state]))
export const listed = (raw: string): State | undefined => {
  const phrase = phraseOf(raw)
  const byName = FELT_BY_NAME.get(phrase)
  if (byName !== undefined) return byName
  const byIdOrName = named(phrase)
  return byIdOrName !== undefined && FELT_IDS.has(byIdOrName.id) ? byIdOrName : undefined
}

export const pickOne = (answer: string): State => {
  const words = phraseOf(answer).split(" ").filter((word) => word !== "")
  for (let start = 0; start < words.length; start++)
    for (let length = Math.min(LONGEST_NAME_WORDS, words.length - start); length >= 1; length--) {
      const state = listed(words.slice(start, start + length).join(" "))
      if (state !== undefined) return state
    }
  return neutral
}

export const lastFelt = (read: readonly SentenceEmotion[], asked: readonly string[]): string => {
  const lastAsked = asked.at(-1)
  return read.find((sentence) => sentence.text === lastAsked)?.emotion ?? NEUTRAL
}

export const readSentences = (answer: string, asked: readonly string[]): readonly SentenceEmotion[] => {
  const found = new Map<number, string>()
  for (const line of answer.split("\n")) {
    const match = /^\s*(\d+)\s*[:.)\-]\s*(.+)$/.exec(line)
    if (match === null) continue
    const state = resolve(match[2]!)
    if (state !== undefined && !found.has(Number(match[1]))) found.set(Number(match[1]), state.id)
  }
  if (asked.length === 1 && !found.has(1)) {
    const only = found.size > 0 ? [...found.values()][0] : resolve(answer)?.id
    if (only !== undefined) found.set(1, only)
  }
  return asked.flatMap((text, index) => {
    const emotion = found.get(index + 1)
    return emotion === undefined ? [] : [{ text, emotion }]
  })
}

export const emotionOfSentence = (
  judgedSentences: readonly SentenceEmotion[] | undefined,
  spoken: string,
): string | undefined => {
  const wanted = spoken.trim()
  return judgedSentences?.find((sentence) => sentence.text === wanted)?.emotion
}
