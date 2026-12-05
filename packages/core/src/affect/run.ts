export * as AffectRun from "./run"

import { Effect } from "effect"
import type { Database } from "../database/database"
import { Senses } from "../visceral/senses"
import { AffectCodec } from "./codec"
import { AffectSensitivity } from "./sensitivity"
import { AffectEngine } from "./engine"
import { AffectStore } from "./store"

type Db = Database.Interface["db"]

export const EMOTION_SOURCE = "emotion"
export const MOOD_SOURCE = "mood"
export const CHARS_PER_TOKEN = 4
export const ABSORB_MS = 250
export const SAVE_MS = 5_000

export type Channel = "thinking" | "speaking"

export interface Live {
  readonly sessionID: string
  readonly state: AffectEngine.State
  chars: number
  held: Map<string, AffectEngine.Firing>
  lastAbsorb: number
  lastSave: number
  fired: number
  codec: AffectCodec.Codec
}

export const on = (officer: unknown): boolean => {
  const settings = (officer ?? {}) as { readonly visceralMode?: unknown; readonly emotions?: unknown }
  return settings.visceralMode === true && settings.emotions === true
}

export const sourceOf = (emotion: string, first = false) => `${EMOTION_SOURCE}:${emotion}${first ? ":first" : ""}`

export const isEmotionSource = (source: string) => source === EMOTION_SOURCE || source.startsWith(`${EMOTION_SOURCE}:`)

const feel = (db: Db, sessionID: string, source: string, text: string, now: number) =>
  Senses.feel(db, sessionID, { source, text, replaces: true }, now).pipe(Effect.asVoid)

const felt = (db: Db, sessionID: string, firing: { readonly emotion: string; readonly text: string; readonly first: boolean }, now: number) =>
  Effect.gen(function* () {
    if (!firing.first && (yield* Senses.waiting(db, sessionID, sourceOf(firing.emotion, true)))) return
    yield* feel(db, sessionID, sourceOf(firing.emotion, firing.first), firing.text, now)
  })

export const begin = (
  db: Db,
  input: {
    readonly sessionID: string
    readonly sensitivity: unknown
    readonly codec?: unknown
    readonly cue?: string
    readonly now?: number
  },
): Effect.Effect<Live> =>
  Effect.gen(function* () {
    const now = input.now ?? Date.now()
    const state = yield* AffectStore.load(db, input.sessionID, now)
    state.sensitivity = AffectSensitivity.of(input.sensitivity)
    yield* AffectStore.absorb(db, input.sessionID, state, now)
    const cue = input.cue?.trim().slice(0, 2_000) ?? ""
    if (cue !== "" && cue !== state.cue) {
      state.cue = cue
      AffectEngine.remind(state, cue, now)
    }
    const mood = AffectEngine.moodChange(state, now)
    if (mood !== undefined && mood !== "") yield* feel(db, input.sessionID, MOOD_SOURCE, mood, now)
    yield* AffectStore.save(db, input.sessionID, state, now)
    return {
      sessionID: input.sessionID,
      state,
      chars: 0,
      held: new Map(),
      lastAbsorb: now,
      lastSave: now,
      fired: 0,
      codec: AffectCodec.codecOf(typeof input.codec === "string" ? input.codec : undefined),
    }
  })

export const feed = (
  db: Db,
  live: Live,
  input: { readonly text: string; readonly channel: Channel; readonly now?: number },
): Effect.Effect<readonly AffectEngine.Firing[]> =>
  Effect.gen(function* () {
    const now = input.now ?? Date.now()
    if (now - live.lastAbsorb >= ABSORB_MS) {
      live.lastAbsorb = now
      yield* AffectStore.absorb(db, live.sessionID, live.state, now)
    }
    live.chars += input.text.length
    const tokens = Math.floor(live.chars / CHARS_PER_TOKEN)
    live.chars -= tokens * CHARS_PER_TOKEN
    const firings = AffectEngine.tick(live.state, { tokens, now, codec: live.codec })
    for (const firing of firings) {
      live.fired++
      if (input.channel === "thinking") yield* felt(db, live.sessionID, firing, now)
      else if (!live.held.get(firing.emotion)?.first) live.held.set(firing.emotion, firing)
    }
    if (now - live.lastSave >= SAVE_MS) {
      live.lastSave = now
      yield* AffectStore.save(db, live.sessionID, live.state, now)
    }
    return firings
  })

export const finish = (db: Db, live: Live, now = Date.now()): Effect.Effect<void> =>
  Effect.gen(function* () {
    AffectEngine.tick(live.state, { tokens: 0, now })
    for (const firing of live.held.values()) yield* felt(db, live.sessionID, firing, now)
    live.held.clear()
    yield* AffectStore.save(db, live.sessionID, live.state, now)
  })
