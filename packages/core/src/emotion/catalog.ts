export type Family =
  | "joy"
  | "excitement"
  | "tenderness"
  | "thought"
  | "neutral"
  | "resolve"
  | "surprise"
  | "fear"
  | "sadness"
  | "anger"
  | "disgust"

export type Kind = "feeling" | "gesture" | "viseme"

export interface State {
  readonly id: string
  readonly name: string
  readonly kind: Kind
  readonly family: Family
  readonly valence: number
  readonly arousal: number
  readonly adult?: boolean
}

export const STATES: readonly State[] = [
  { id: "neutral", name: "Neutral", kind: "feeling", family: "neutral", valence: 0, arousal: 0.25 },
  { id: "frustrated", name: "Frustrated", kind: "feeling", family: "anger", valence: -0.6, arousal: 0.65 },
  { id: "happy", name: "Happy", kind: "feeling", family: "joy", valence: 0.8, arousal: 0.55 },
  { id: "disgusted", name: "Disgusted", kind: "feeling", family: "disgust", valence: -0.7, arousal: 0.5 },
  { id: "hopeful", name: "Hopeful", kind: "feeling", family: "joy", valence: 0.6, arousal: 0.4 },
  { id: "overwhelmed", name: "Overwhelmed", kind: "feeling", family: "fear", valence: -0.6, arousal: 0.8 },
  { id: "enraged", name: "Enraged", kind: "feeling", family: "anger", valence: -0.9, arousal: 0.95 },
  { id: "lovestruck", name: "Lovestruck", kind: "feeling", family: "tenderness", valence: 0.85, arousal: 0.6 },
  { id: "anxious", name: "Anxious", kind: "feeling", family: "fear", valence: -0.55, arousal: 0.7 },
  { id: "goofy", name: "Goofy", kind: "feeling", family: "joy", valence: 0.6, arousal: 0.65 },
  { id: "sad", name: "Sad", kind: "feeling", family: "sadness", valence: -0.7, arousal: 0.2 },
  { id: "confident", name: "Confident", kind: "feeling", family: "resolve", valence: 0.6, arousal: 0.5 },
  { id: "angry", name: "Angry", kind: "feeling", family: "anger", valence: -0.75, arousal: 0.8 },
  { id: "mischievous", name: "Mischievous", kind: "feeling", family: "joy", valence: 0.5, arousal: 0.6 },
  { id: "confused", name: "Confused", kind: "feeling", family: "thought", valence: -0.3, arousal: 0.45 },
  { id: "shocked", name: "Shocked", kind: "feeling", family: "surprise", valence: -0.4, arousal: 0.9 },
  { id: "smug", name: "Smug", kind: "feeling", family: "joy", valence: 0.4, arousal: 0.4 },
  { id: "ashamed", name: "Ashamed", kind: "feeling", family: "sadness", valence: -0.7, arousal: 0.35 },
  { id: "ecstatic", name: "Ecstatic", kind: "feeling", family: "excitement", valence: 0.95, arousal: 0.95 },
  { id: "shaky", name: "Shaky", kind: "feeling", family: "fear", valence: -0.5, arousal: 0.7 },
  { id: "exertion", name: "Exertion", kind: "feeling", family: "resolve", valence: -0.2, arousal: 0.85 },
  { id: "hysterical", name: "Hysterical", kind: "feeling", family: "fear", valence: -0.5, arousal: 1 },
  { id: "suspicious", name: "Suspicious", kind: "feeling", family: "thought", valence: -0.4, arousal: 0.5 },
  { id: "shy", name: "Shy", kind: "feeling", family: "tenderness", valence: 0.1, arousal: 0.35 },
  { id: "frightened", name: "Frightened", kind: "feeling", family: "fear", valence: -0.8, arousal: 0.85 },
  { id: "pain", name: "Pain", kind: "feeling", family: "sadness", valence: -0.85, arousal: 0.8 },
  { id: "dazed", name: "Dazed", kind: "feeling", family: "neutral", valence: -0.2, arousal: 0.15 },
  { id: "screaming", name: "Screaming", kind: "feeling", family: "fear", valence: -0.7, arousal: 1 },
  { id: "yelling", name: "Yelling", kind: "feeling", family: "anger", valence: -0.6, arousal: 0.95 },
  { id: "laughing", name: "Laughing", kind: "feeling", family: "joy", valence: 0.85, arousal: 0.8 },
  { id: "crying", name: "Crying", kind: "feeling", family: "sadness", valence: -0.85, arousal: 0.6 },
  { id: "embarrassed", name: "Embarrassed", kind: "feeling", family: "fear", valence: -0.4, arousal: 0.55 },
  { id: "determined", name: "Determined", kind: "feeling", family: "resolve", valence: 0.4, arousal: 0.7 },
  { id: "bored", name: "Bored", kind: "feeling", family: "neutral", valence: -0.3, arousal: 0.05 },
  { id: "eye-roll", name: "Eye Roll", kind: "gesture", family: "disgust", valence: -0.4, arousal: 0.35 },
  { id: "wink", name: "Wink", kind: "gesture", family: "joy", valence: 0.5, arousal: 0.5 },
  { id: "thinking", name: "Thinking", kind: "feeling", family: "thought", valence: 0.1, arousal: 0.3 },
  { id: "seductive", name: "Seductive", kind: "feeling", family: "tenderness", valence: 0.6, arousal: 0.5 },
  { id: "relieved", name: "Relieved", kind: "feeling", family: "tenderness", valence: 0.6, arousal: 0.2 },
  { id: "bite-lip", name: "Lip Bite", kind: "gesture", family: "tenderness", valence: 0.4, arousal: 0.5 },
  { id: "crazy", name: "Crazy", kind: "feeling", family: "excitement", valence: 0.1, arousal: 0.95 },
  { id: "speaking-ah", name: "Speaking Ah", kind: "viseme", family: "neutral", valence: 0, arousal: 0.3 },
  { id: "speaking-oh", name: "Speaking Oh", kind: "viseme", family: "neutral", valence: 0, arousal: 0.3 },
  { id: "speaking-ee", name: "Speaking Ee", kind: "viseme", family: "neutral", valence: 0, arousal: 0.3 },
  { id: "speaking-mm", name: "Speaking Mm", kind: "viseme", family: "neutral", valence: 0, arousal: 0.3 },
  { id: "worried", name: "Worried", kind: "feeling", family: "fear", valence: -0.5, arousal: 0.55 },
  { id: "grumpy", name: "Grumpy", kind: "feeling", family: "anger", valence: -0.5, arousal: 0.4 },
  { id: "surprised", name: "Surprised", kind: "feeling", family: "surprise", valence: 0.2, arousal: 0.8 },
  { id: "pouting", name: "Pouting", kind: "feeling", family: "sadness", valence: -0.3, arousal: 0.35 },
  { id: "sleepy", name: "Sleepy", kind: "feeling", family: "neutral", valence: 0, arousal: 0.05 },
  { id: "skeptical", name: "Skeptical", kind: "feeling", family: "thought", valence: -0.3, arousal: 0.4 },
  { id: "content", name: "Content", kind: "feeling", family: "tenderness", valence: 0.6, arousal: 0.15 },
  { id: "awkward", name: "Awkward", kind: "feeling", family: "fear", valence: -0.3, arousal: 0.5 },
  { id: "contempt", name: "Contempt", kind: "feeling", family: "disgust", valence: -0.7, arousal: 0.45 },
  { id: "pleading", name: "Pleading", kind: "feeling", family: "sadness", valence: -0.5, arousal: 0.65 },
  { id: "disappointed", name: "Disappointed", kind: "feeling", family: "sadness", valence: -0.6, arousal: 0.25 },
  { id: "sheepish", name: "Sheepish", kind: "feeling", family: "fear", valence: -0.2, arousal: 0.4 },
  { id: "amazed", name: "Amazed", kind: "feeling", family: "surprise", valence: 0.7, arousal: 0.8 },
  { id: "kissy", name: "Kissy", kind: "gesture", family: "tenderness", valence: 0.6, arousal: 0.5 },
  { id: "yawning", name: "Yawning", kind: "gesture", family: "neutral", valence: 0, arousal: 0.05 },
  { id: "touched", name: "Touched", kind: "feeling", family: "tenderness", valence: 0.7, arousal: 0.4 },
  { id: "awestruck", name: "Awestruck", kind: "feeling", family: "surprise", valence: 0.7, arousal: 0.7 },
  { id: "blue-steel", name: "Blue Steel", kind: "gesture", family: "resolve", valence: 0.3, arousal: 0.4 },
  { id: "bug-eyed", name: "Bug-Eyed", kind: "gesture", family: "surprise", valence: -0.2, arousal: 0.9 },
  { id: "cross-eyed", name: "Cross-Eyed", kind: "gesture", family: "joy", valence: 0.4, arousal: 0.6 },
  { id: "sobbing", name: "Sobbing", kind: "feeling", family: "sadness", valence: -0.95, arousal: 0.8 },
  { id: "delight", name: "Delight", kind: "feeling", family: "joy", valence: 0.9, arousal: 0.7 },
  { id: "drowsy", name: "Drowsy", kind: "feeling", family: "neutral", valence: 0, arousal: 0.08 },
  { id: "duck-face", name: "Duck Face", kind: "gesture", family: "joy", valence: 0.3, arousal: 0.4 },
  { id: "femme-fatale", name: "Femme Fatale", kind: "gesture", family: "resolve", valence: 0.4, arousal: 0.45 },
  { id: "fish-face", name: "Fish Face", kind: "gesture", family: "joy", valence: 0.4, arousal: 0.5 },
  { id: "gag", name: "Gag", kind: "feeling", family: "disgust", valence: -0.8, arousal: 0.7 },
  { id: "gasp", name: "Gasp", kind: "feeling", family: "surprise", valence: -0.1, arousal: 0.9 },
  { id: "giggle", name: "Giggle", kind: "feeling", family: "joy", valence: 0.8, arousal: 0.65 },
  { id: "lick-lip", name: "Lick Lip", kind: "gesture", family: "tenderness", valence: 0.5, arousal: 0.5 },
  { id: "lip-bite", name: "Lip Bite (firm)", kind: "gesture", family: "tenderness", valence: 0.4, arousal: 0.55 },
  { id: "lip-twist", name: "Lip Twist", kind: "gesture", family: "thought", valence: -0.2, arousal: 0.35 },
  { id: "mouth-agape", name: "Mouth Agape", kind: "gesture", family: "surprise", valence: -0.1, arousal: 0.85 },
  { id: "one-brow-raised", name: "One Brow Raised", kind: "gesture", family: "thought", valence: -0.1, arousal: 0.4 },
  { id: "puffy-cheeks", name: "Puffy Cheeks", kind: "gesture", family: "sadness", valence: -0.2, arousal: 0.45 },
  { id: "puppy-eyes", name: "Puppy Eyes", kind: "gesture", family: "tenderness", valence: 0.1, arousal: 0.4 },
  { id: "quiver", name: "Quiver", kind: "feeling", family: "fear", valence: -0.6, arousal: 0.6 },
  { id: "satisfied", name: "Satisfied", kind: "feeling", family: "joy", valence: 0.7, arousal: 0.25 },
  { id: "scared", name: "Scared", kind: "feeling", family: "fear", valence: -0.75, arousal: 0.8 },
  { id: "scrunch", name: "Nose Scrunch", kind: "gesture", family: "disgust", valence: -0.3, arousal: 0.45 },
  { id: "seething", name: "Seething", kind: "feeling", family: "anger", valence: -0.85, arousal: 0.75 },
  { id: "side-eye", name: "Side-Eye", kind: "gesture", family: "thought", valence: -0.4, arousal: 0.4 },
  { id: "snarl-lip", name: "Snarl", kind: "gesture", family: "anger", valence: -0.7, arousal: 0.7 },
  { id: "tongue-stick", name: "Sticking Tongue Out", kind: "gesture", family: "joy", valence: 0.5, arousal: 0.6 },
  { id: "surprised-mild", name: "Mildly Surprised", kind: "feeling", family: "surprise", valence: 0.2, arousal: 0.5 },
  { id: "teeth-clench", name: "Teeth Clench", kind: "gesture", family: "anger", valence: -0.6, arousal: 0.75 },
  { id: "terrified", name: "Terrified", kind: "feeling", family: "fear", valence: -0.95, arousal: 0.95 },
  { id: "tongue-bite", name: "Tongue Bite", kind: "gesture", family: "joy", valence: 0.4, arousal: 0.5 },
  { id: "tongue-out", name: "Tongue Out", kind: "gesture", family: "joy", valence: 0.5, arousal: 0.55 },
  { id: "tongue-wink", name: "Tongue Wink", kind: "gesture", family: "joy", valence: 0.6, arousal: 0.6 },
  { id: "whistle", name: "Whistle", kind: "gesture", family: "joy", valence: 0.3, arousal: 0.35 },
  { id: "wince", name: "Wince", kind: "feeling", family: "sadness", valence: -0.5, arousal: 0.6 },
  { id: "worried-lip-bite", name: "Worried Lip Bite", kind: "gesture", family: "fear", valence: -0.5, arousal: 0.55 },
  { id: "orgasm", name: "Orgasm", kind: "feeling", family: "excitement", valence: 0.9, arousal: 1, adult: true },
  { id: "ahegao", name: "Ahegao", kind: "gesture", family: "excitement", valence: 0.6, arousal: 1, adult: true },
]

export const NEUTRAL = "neutral"

const keyOf = (word: string) => word.trim().toLowerCase().replace(/[\s_]+/g, "-")

const BY_ID: ReadonlyMap<string, State> = new Map(STATES.map((state) => [state.id, state]))

const BY_NAME: ReadonlyMap<string, State> = new Map(STATES.map((state) => [keyOf(state.name), state]))

export const byId = (id: string): State | undefined => BY_ID.get(id)

export const named = (word: string): State | undefined => BY_ID.get(keyOf(word)) ?? BY_NAME.get(keyOf(word))

export const neutral: State = BY_ID.get(NEUTRAL)!

export const felt: readonly State[] = STATES.filter((state) => state.kind !== "viseme" && state.adult !== true)
