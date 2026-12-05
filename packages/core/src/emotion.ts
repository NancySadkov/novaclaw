export * as Emotion from "./emotion"

import { Sentence } from "./sentence"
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

const SENTENCE_LIMIT = 16
const SENTENCE_LIMIT_CHARS = 400

export interface SentenceEmotion {
  readonly text: string
  readonly emotion: string
}

export const judged = (reply: string): readonly string[] => Sentence.split(reply).slice(0, SENTENCE_LIMIT)

const ASKED_BY = "This is a question from the harness about your own words, not a message from the operator."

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

export const MAX_SYNONYMS = 64

export const wordOf = (raw: string): string => phraseOf(raw).slice(0, 40)

export const synonymsOf = (raw: unknown): Readonly<Record<string, string>> => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {}
  const kept: [string, string][] = []
  for (const [word, target] of Object.entries(raw as Record<string, unknown>)) {
    const key = wordOf(word)
    const state = typeof target === "string" ? listed(target) : undefined
    if (key === "" || state === undefined || listed(key) !== undefined) continue
    kept.push([key, state.id])
    if (kept.length >= MAX_SYNONYMS) break
  }
  return Object.fromEntries(kept)
}

export const DEFAULT_SYNONYMS: Readonly<Record<string, string>> = {
  loving: "lovestruck",
  "in love": "lovestruck",
  adoring: "lovestruck",
  joyous: "delight",
  joyful: "delight",
  elated: "ecstatic",
  heartbroken: "sobbing",
  tearful: "crying",
  furious: "enraged",
  livid: "enraged",
  nervous: "anxious",
  exhausted: "drowsy",
  giddy: "goofy",
  playful: "mischievous",
  flirty: "seductive",
  sorry: "sheepish",
  grateful: "touched",
  peaceful: "content",
  calm: "content",
  proud: "smug",
  blushing: "shy",
}

export const expressed = (raw: string, synonyms: Readonly<Record<string, string>> = {}): State | undefined => {
  const exact = listed(raw)
  if (exact !== undefined) return exact
  const word = wordOf(raw)
  const mapped = synonyms[word] ?? DEFAULT_SYNONYMS[word]
  if (mapped !== undefined) return listed(mapped)
  const near = resolve(raw)
  return near !== undefined && FELT_IDS.has(near.id) ? near : undefined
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
