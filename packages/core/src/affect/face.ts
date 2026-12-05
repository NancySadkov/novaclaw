export * as AffectFace from "./face"

import { Emotion } from "../emotion"

export const SHOWN_FROM = 0.05

export const FACES: Readonly<Record<string, string>> = {
  pleasure: "content",
  pain: "pain",
  surprise: "surprised",
  weird: "awkward",
  funny: "laughing",
  love: "lovestruck",
  lonely: "sad",
  missing: "pleading",
  happy: "happy",
  sad: "sad",
  denial: "skeptical",
  embarrassed: "embarrassed",
  shame: "ashamed",
  guilt: "sheepish",
  grief: "crying",
  annoyed: "frustrated",
  scared: "scared",
  tired: "sleepy",
  nostalgic: "touched",
  hungry: "lick-lip",
  curious: "thinking",
  relief: "relieved",
}

export interface Felt {
  readonly emotion: string
  readonly name: string
  readonly intensity: number
}

export const stateOf = (felt: Pick<Felt, "emotion" | "name">, synonyms: Readonly<Record<string, string>> = {}): Emotion.State =>
  Emotion.byId(FACES[felt.emotion] ?? "") ??
  Emotion.expressed(felt.name, synonyms) ??
  Emotion.expressed(felt.emotion, synonyms) ??
  Emotion.neutral

export const prevalent = (felt: readonly Felt[]): Felt | undefined =>
  felt.reduce<Felt | undefined>(
    (best, item) => (item.intensity >= SHOWN_FROM && (best === undefined || item.intensity > best.intensity) ? item : best),
    undefined,
  )

export const faceOf = (felt: readonly Felt[], synonyms: Readonly<Record<string, string>> = {}): string => {
  const top = prevalent(felt)
  return top === undefined ? Emotion.NEUTRAL : stateOf(top, synonyms).id
}
