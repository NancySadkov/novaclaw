export * as Touch from "./touch"

export interface Kind {
  readonly id: string
  readonly emoji: string
  readonly image?: string
  readonly label: string
  readonly given: string
  readonly felt: string
  readonly manner: Manner
  readonly action?: Action
  readonly userOnly?: boolean
}

export const ACTIONS = ["hold", "release", "mute", "unmute"] as const
export type Action = (typeof ACTIONS)[number]

export const actionOf = (raw: unknown): Action | undefined =>
  typeof raw === "string" ? ACTIONS.find((action) => action === raw.trim().toLowerCase()) : undefined

export const PALETTE: readonly Kind[] = [
  { id: "wave", emoji: "👋", label: "Wave", given: "waves at you", felt: "waved at you", manner: "casually" },
  { id: "poke", emoji: "👉", label: "Poke", given: "pokes you", felt: "poked you", manner: "casually" },
  { id: "tap_shoulder", emoji: "🫳", label: "Tap shoulder", given: "taps your shoulder", felt: "tapped your shoulder", manner: "casually" },
  { id: "high_five", emoji: "🙌", label: "High five", given: "gives you a high five", felt: "gave you a high five", manner: "casually" },
  { id: "pat_head", emoji: "🤚", label: "Pat head", given: "pats your head", felt: "patted your head", manner: "gently" },
  { id: "hold_hand", emoji: "🤝", label: "Hold hand", given: "takes your hand", felt: "took your hand", manner: "gently" },
  { id: "squeeze_hand", emoji: "✊", label: "Squeeze hand", given: "squeezes your hand", felt: "squeezed your hand", manner: "gently" },
  { id: "stroke_hair", emoji: "💆", label: "Stroke hair", given: "strokes your hair", felt: "stroked your hair", manner: "gently" },
  { id: "caress_cheek", emoji: "🫶", label: "Caress cheek", given: "caresses your cheek", felt: "caressed your cheek", manner: "sensually" },
  { id: "nudge", emoji: "🫸", label: "Nudge", given: "nudges you", felt: "nudged you", manner: "casually" },
  { id: "tickle", emoji: "🪶", label: "Tickle", given: "tickles you", felt: "tickled you", manner: "casually" },
  { id: "lean_on", emoji: "🫂", label: "Lean on", given: "leans on your shoulder", felt: "leaned on your shoulder", manner: "gently" },
  { id: "hug", emoji: "🤗", label: "Hug", given: "hugs you", felt: "hugged you", manner: "gently" },
  { id: "cuddle", emoji: "🧸", label: "Cuddle", given: "cuddles up to you", felt: "cuddled up to you", manner: "gently" },
  { id: "kiss_hand", emoji: "💐", label: "Kiss hand", given: "kisses your hand", felt: "kissed your hand", manner: "gently" },
  { id: "kiss_forehead", emoji: "😚", label: "Kiss forehead", given: "kisses your forehead", felt: "kissed your forehead", manner: "gently" },
  { id: "kiss_cheek", emoji: "😘", label: "Kiss cheek", given: "kisses your cheek", felt: "kissed your cheek", manner: "gently" },
  { id: "kiss_lips", emoji: "💋", label: "Kiss lips", given: "kisses you on the lips", felt: "kissed you on the lips", manner: "sensually" },
  { id: "hold", emoji: "🫷", label: "Hold", given: "holds you in place", felt: "held you in place", manner: "gently", action: "hold" },
  { id: "release", emoji: "🕊️", label: "Release", given: "lets you go", felt: "let you go", manner: "gently", action: "release" },
  { id: "mute", emoji: "🤫", label: "Mute", given: "puts a finger on your lips", felt: "put a finger on your lips", manner: "gently", action: "mute" },
  { id: "unmute", emoji: "🗣️", label: "Unmute", given: "lifts the finger from your lips", felt: "lifted the finger from your lips", manner: "gently", action: "unmute" },
]

const BY_ID: ReadonlyMap<string, Kind> = new Map(PALETTE.map((kind) => [kind.id, kind]))

export const vocabularyOf = (kinds: readonly Kind[]): string => kinds.map((kind) => kind.id).join(", ")

export const offeredTo = (kinds: readonly Kind[]): readonly Kind[] => kinds.filter((kind) => kind.userOnly !== true)

export const named = (raw: string): Kind | undefined =>
  BY_ID.get(
    raw
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_"),
  )

export const MANNERS = ["gently", "casually", "sensually", "intensely", "roughly"] as const

export type Manner = (typeof MANNERS)[number]

export const DEFAULT_MANNER: Manner = "gently"

export const MANNER_LIST = `${MANNERS.slice(0, -1).join(", ")} or ${MANNERS.at(-1)}`

export const mannerOf = (raw: unknown): Manner | undefined => {
  if (typeof raw !== "string") return undefined
  const text = raw.trim().toLowerCase()
  return MANNERS.find((manner) => manner === text)
}

export const sensation = (who: string, kind: Kind, manner: Manner): string => `${who} just ${kind.felt} ${manner}...`

export const givenAs = (kind: Kind, manner: Manner): string => `${kind.given} ${manner}`

export const ARRIVALS = ["thought", "tool"] as const
export type Arrival = (typeof ARRIVALS)[number]

export const arrivalOf = (value: unknown): Arrival => ARRIVALS.find((arrival) => arrival === value) ?? "thought"
