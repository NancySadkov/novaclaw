export * as Touch from "./touch"

export interface Kind {
  readonly id: string
  readonly emoji: string
  readonly label: string
  readonly given: string
  readonly felt: string
  readonly intensity: number
}

export const PALETTE: readonly Kind[] = [
  { id: "wave", emoji: "👋", label: "Wave", given: "waves at you", felt: "waved at you", intensity: 0.2 },
  { id: "poke", emoji: "👉", label: "Poke", given: "pokes you", felt: "poked you", intensity: 0.3 },
  { id: "tap_shoulder", emoji: "🫳", label: "Tap shoulder", given: "taps your shoulder", felt: "tapped your shoulder", intensity: 0.3 },
  { id: "high_five", emoji: "🙌", label: "High five", given: "gives you a high five", felt: "gave you a high five", intensity: 0.6 },
  { id: "pat_head", emoji: "🤚", label: "Pat head", given: "pats your head", felt: "patted your head", intensity: 0.3 },
  { id: "hold_hand", emoji: "🤝", label: "Hold hand", given: "takes your hand", felt: "took your hand", intensity: 0.4 },
  { id: "squeeze_hand", emoji: "✊", label: "Squeeze hand", given: "squeezes your hand", felt: "squeezed your hand", intensity: 0.5 },
  { id: "stroke_hair", emoji: "💆", label: "Stroke hair", given: "strokes your hair", felt: "stroked your hair", intensity: 0.4 },
  { id: "caress_cheek", emoji: "🫶", label: "Caress cheek", given: "caresses your cheek", felt: "caressed your cheek", intensity: 0.5 },
  { id: "nudge", emoji: "🫸", label: "Nudge", given: "nudges you", felt: "nudged you", intensity: 0.4 },
  { id: "tickle", emoji: "🪶", label: "Tickle", given: "tickles you", felt: "tickled you", intensity: 0.6 },
  { id: "lean_on", emoji: "🫂", label: "Lean on", given: "leans on your shoulder", felt: "leaned on your shoulder", intensity: 0.4 },
  { id: "hug", emoji: "🤗", label: "Hug", given: "hugs you", felt: "hugged you", intensity: 0.6 },
  { id: "cuddle", emoji: "🧸", label: "Cuddle", given: "cuddles up to you", felt: "cuddled up to you", intensity: 0.6 },
  { id: "kiss_hand", emoji: "💐", label: "Kiss hand", given: "kisses your hand", felt: "kissed your hand", intensity: 0.5 },
  { id: "kiss_forehead", emoji: "😚", label: "Kiss forehead", given: "kisses your forehead", felt: "kissed your forehead", intensity: 0.5 },
  { id: "kiss_cheek", emoji: "😘", label: "Kiss cheek", given: "kisses your cheek", felt: "kissed your cheek", intensity: 0.6 },
  { id: "kiss_lips", emoji: "💋", label: "Kiss lips", given: "kisses you on the lips", felt: "kissed you on the lips", intensity: 0.8 },
]

const BY_ID: ReadonlyMap<string, Kind> = new Map(PALETTE.map((kind) => [kind.id, kind]))

export const VOCABULARY = PALETTE.map((kind) => kind.id).join(", ")

export const named = (raw: string): Kind | undefined =>
  BY_ID.get(
    raw
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_"),
  )

export const intensityOf = (raw: string): number | undefined => {
  const text = raw.trim()
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(text)) return undefined
  const value = Number(text)
  return value >= 0 && value <= 1 ? value : undefined
}

export const LEVELS = [
  "Delicately",
  "Softly",
  "Tenderly",
  "Gently",
  "Sensually",
  "Ardently",
  "Passionately",
  "Fervently",
  "Intensely",
  "Fiercely",
] as const

export type Level = (typeof LEVELS)[number]

export const levelIndexOf = (intensity: number): number => {
  if (!Number.isFinite(intensity)) return 0
  const tenths = Math.ceil(Number((intensity * LEVELS.length).toFixed(6))) - 1
  return Math.max(0, Math.min(LEVELS.length - 1, tenths))
}

export const levelOf = (intensity: number): Level => LEVELS[levelIndexOf(intensity)]!

export const intensityOfLevel = (index: number): number =>
  (Math.max(0, Math.min(LEVELS.length - 1, Math.round(index))) + 1) / LEVELS.length

export const adverbOf = (intensity: number): string => levelOf(intensity).toLowerCase()

export const sensation = (who: string, kind: Kind, intensity: number): string =>
  `${who} just ${kind.felt} ${adverbOf(intensity)}...`

export const givenAs = (kind: Kind, intensity: number): string => `${kind.given} ${adverbOf(intensity)}`

export const ARRIVALS = ["thought", "tool"] as const
export type Arrival = (typeof ARRIVALS)[number]

export const arrivalOf = (value: unknown): Arrival => ARRIVALS.find((arrival) => arrival === value) ?? "thought"
