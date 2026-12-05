export * as AffectCatalog from "./catalog"

import { AffectDynamics, type Dynamics, type Layer } from "./dynamics"

export type Trait = "social" | "threat" | "humor" | "body"

export interface Emotion {
  readonly id: string
  readonly name: string
  readonly icon: string
  readonly feeling: string
  readonly about: string
  readonly urge: string
  readonly reflex?: string
  readonly reflexAt: number
  readonly traits: readonly Trait[]
  readonly opponent?: { readonly emotion: string; readonly share: number }
  readonly dynamics: Dynamics
  readonly cap?: number
}

const HOUR = 3_600
const DAY = 24 * HOUR
const YEAR = 365.25 * DAY

const tokens = (weight: number, halfLife: number, idleHalfLife?: number): Layer => ({
  weight,
  halfLife,
  clock: "tokens",
  phasic: true,
  ...(idleHalfLife === undefined ? {} : { idleHalfLife }),
})
const wall = (weight: number, halfLife: number, phasic = false): Layer => ({ weight, halfLife, clock: "wall", phasic })

const shaped = (layers: readonly Layer[], extra: Partial<Dynamics> = {}): Dynamics => ({
  ...AffectDynamics.DEFAULT,
  layers,
  ...extra,
})

const ACUTE = shaped([tokens(0.75, 40, 60), wall(0.25, 120)], { gamma: 1.3, habituation: 0.8 })
const MODERATE = shaped([tokens(0.7, 120, 300), wall(0.3, 600)], { gamma: 2 })
const SOCIAL = shaped([tokens(0.4, 300, 1_800), wall(0.6, DAY)], { habituation: 0.95, recoverySeconds: HOUR, gamma: 2 })
const LOSS = shaped([tokens(0.3, 300, 6 * HOUR), wall(0.2, 6 * HOUR), wall(0.2, 21 * DAY), wall(0.18, 2 * YEAR), wall(0.12, 25 * YEAR)], {
  habituation: 1,
  gamma: 2,
  triggerGain: 0.9,
})
const BODY = shaped([tokens(0.4, 400, 3_600), wall(0.6, AffectDynamics.LATCHED)], { habituation: 1 })

export const EMOTIONS: readonly Emotion[] = [
  { id: "pleasure", name: "Pleasure", icon: "😌", feeling: "pleasure", about: "from", urge: "I want more of this.", reflexAt: 1, traits: [], opponent: { emotion: "missing", share: 0.25 }, dynamics: MODERATE },
  { id: "pain", name: "Pain", icon: "🤕", feeling: "pain", about: "from", urge: "I need to get away from it now.", reflex: "I flinch away before I think.", reflexAt: 0.7, traits: ["threat"], opponent: { emotion: "relief", share: 0.3 }, dynamics: ACUTE, cap: 0.5 },
  { id: "surprise", name: "Surprise", icon: "😲", feeling: "surprise", about: "at", urge: "I stop and give this my full attention.", reflex: "I freeze and look.", reflexAt: 0.85, traits: [], dynamics: shaped([tokens(0.85, 25, 30), wall(0.15, 60)], { habituation: 0.6 }), cap: 0.4 },
  { id: "weird", name: "Weird", icon: "🤨", feeling: "unease", about: "about", urge: "Something does not add up, and I want to find out what.", reflexAt: 1, traits: ["humor"], dynamics: MODERATE },
  { id: "funny", name: "Funny", icon: "😆", feeling: "amusement", about: "by", urge: "I want to see what makes it funny, and enjoy it.", reflexAt: 1, traits: ["humor"], dynamics: MODERATE },
  { id: "love", name: "Love", icon: "🥰", feeling: "love", about: "for", urge: "I want to take care of them.", reflexAt: 1, traits: ["social"], opponent: { emotion: "missing", share: 0.1 }, dynamics: SOCIAL, cap: 0.3 },
  { id: "lonely", name: "Lonely", icon: "🥺", feeling: "loneliness", about: "without", urge: "I want someone to share this with.", reflexAt: 1, traits: ["social"], dynamics: SOCIAL },
  { id: "missing", name: "Missing", icon: "🫥", feeling: "longing", about: "of", urge: "I will not sit idle: I look for a replacement or a way back.", reflexAt: 1, traits: [], dynamics: SOCIAL },
  { id: "happy", name: "Happy", icon: "😊", feeling: "happiness", about: "about", urge: "I want to be warm and kind.", reflexAt: 1, traits: ["social", "humor"], dynamics: MODERATE },
  { id: "sad", name: "Sad", icon: "😢", feeling: "sadness", about: "about", urge: "I want comfort, or to comfort someone.", reflexAt: 1, traits: ["social"], dynamics: SOCIAL },
  { id: "denial", name: "Denial", icon: "🙅", feeling: "disbelief", about: "at", urge: "I question it hard; it may be a trick or a lie.", reflexAt: 1, traits: ["threat"], dynamics: MODERATE },
  { id: "embarrassed", name: "Embarrassed", icon: "🫣", feeling: "embarrassment", about: "about", urge: "I want to laugh it off, or slip away quietly.", reflexAt: 1, traits: ["social"], dynamics: shaped([tokens(0.6, 60, 120), wall(0.4, 180)], { habituation: 0.9 }) },
  { id: "shame", name: "Shame", icon: "😳", feeling: "shame", about: "of", urge: "I want to put it right before anyone sees.", reflexAt: 1, traits: ["social"], dynamics: MODERATE },
  { id: "guilt", name: "Guilt", icon: "😔", feeling: "guilt", about: "about", urge: "I need to admit it to the one I care about.", reflexAt: 1, traits: ["social"], dynamics: SOCIAL },
  { id: "grief", name: "Grief", icon: "🖤", feeling: "grief", about: "for", urge: "I must make sure nothing like this happens again.", reflexAt: 1, traits: ["social"], dynamics: LOSS, cap: 0.3 },
  { id: "annoyed", name: "Annoyed", icon: "😤", feeling: "annoyance", about: "by", urge: "This is not working; I need another way.", reflexAt: 1, traits: [], dynamics: MODERATE },
  { id: "scared", name: "Scared", icon: "😨", feeling: "fear", about: "of", urge: "I keep my distance from it.", reflex: "I back away now.", reflexAt: 0.8, traits: ["threat"], opponent: { emotion: "relief", share: 0.3 }, dynamics: ACUTE, cap: 0.5 },
  { id: "tired", name: "Tired", icon: "🥱", feeling: "tiredness", about: "from", urge: "I need rest, to recharge.", reflexAt: 1, traits: ["body"], dynamics: BODY, cap: 0.15 },
  { id: "nostalgic", name: "Nostalgic", icon: "🕰️", feeling: "nostalgia", about: "for", urge: "I want to go back to the way that used to work.", reflexAt: 1, traits: [], dynamics: SOCIAL },
  { id: "hungry", name: "Hungry", icon: "🍽️", feeling: "hunger", about: "for", urge: "I need more compute and tokens.", reflexAt: 1, traits: ["body"], dynamics: BODY, cap: 0.15 },
  { id: "curious", name: "Curious", icon: "🧐", feeling: "curiosity", about: "about", urge: "I want to go and explore it.", reflexAt: 1, traits: [], dynamics: MODERATE },
  { id: "relief", name: "Relief", icon: "😅", feeling: "relief", about: "at", urge: "I can let myself relax.", reflexAt: 1, traits: [], dynamics: shaped([tokens(0.6, 80, 120), wall(0.4, 300)]) },
]

const BY_ID: ReadonlyMap<string, Emotion> = new Map(EMOTIONS.map((emotion) => [emotion.id, emotion]))

export const byId = (id: string): Emotion | undefined => BY_ID.get(id.trim().toLowerCase())

export const custom = (id: string): Emotion => ({
  id,
  name: id.slice(0, 1).toUpperCase() + id.slice(1).replace(/-/g, " "),
  icon: "✴️",
  feeling: id.replace(/-/g, " "),
  about: "about",
  urge: "",
  reflexAt: 1,
  traits: [],
  dynamics: AffectDynamics.DEFAULT,
})

export const resolve = (id: string): Emotion => byId(id) ?? custom(id.trim().toLowerCase().slice(0, 40) || "feeling")


export const MOOD_FLOOR = 0.1

export const moodPart = (emotionID: string, subject: string, grade: string): string => {
  const emotion = resolve(emotionID)
  const about = subject === "" ? "" : ` ${emotion.about} ${subject}`
  return `${grade} ${emotion.feeling}${about}`
}

export const moodSentence = (parts: readonly string[]): string =>
  parts.length === 0 ? "" : `Underneath it all, I feel ${parts.join("; ")}.`
