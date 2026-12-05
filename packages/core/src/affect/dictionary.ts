export * as AffectDictionary from "./dictionary"

import { AffectCatalog } from "./catalog"
import { AffectDynamics, type Dynamics } from "./dynamics"
import type { AffectEngine } from "./engine"
import type { AffectSensitivity } from "./sensitivity"

export const DEFAULT_CAP = 0.2
export const CUSTOM_LIFESPAN = 600
export const CUSTOM_DECAY = 120
export const MIN_DECAY = 1
export const MAX_DECAY = 1_000_000
export const MIN_LIFESPAN = 1
export const MAX_LIFESPAN = 100 * 365.25 * 24 * 3_600
export const MAX_CUSTOM = 64
export const MAX_WORD = 40

export interface Settings {
  readonly cap?: number
  readonly lifespan?: number | null
  readonly decay?: number
}

export interface Custom extends Settings {
  readonly word: string
  readonly icon?: string
}

export interface Config {
  readonly overrides?: Readonly<Record<string, Settings>>
  readonly custom?: readonly Custom[]
}

export interface Entry {
  readonly id: string
  readonly name: string
  readonly icon: string
  readonly word: string
  readonly cap: number
  readonly lifespan: number | null
  readonly decay: number
  readonly builtin: boolean
  readonly changed: boolean
}

export const idOf = (word: string): string =>
  word.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, MAX_WORD)

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const capOf = (value: unknown, fallback: number) => (finite(value) ? Math.max(0, Math.min(1, value)) : fallback)
const decayOf = (value: unknown, fallback: number) => (finite(value) ? Math.max(MIN_DECAY, Math.min(MAX_DECAY, value)) : fallback)
const lifespanOf = (value: unknown, fallback: number | null): number | null => {
  if (value === null) return null
  return finite(value) ? Math.max(MIN_LIFESPAN, Math.min(MAX_LIFESPAN, value)) : fallback
}

export const decayIn = (dynamics: Dynamics): number => dynamics.layers.find((layer) => layer.phasic)?.halfLife ?? CUSTOM_DECAY

export const lifespanIn = (dynamics: Dynamics): number | null => {
  const lingering = dynamics.layers.filter((layer) => !layer.phasic)
  if (lingering.length === 0) return CUSTOM_LIFESPAN
  const longest = Math.max(...lingering.map((layer) => layer.halfLife))
  return Number.isFinite(longest) ? longest : null
}

const builtin = (emotion: AffectCatalog.Emotion, settings: Settings | undefined): Entry => {
  const cap = emotion.cap ?? DEFAULT_CAP
  const decay = decayIn(emotion.dynamics)
  const lifespan = lifespanIn(emotion.dynamics)
  const entry = {
    id: emotion.id,
    name: emotion.name,
    icon: emotion.icon,
    word: emotion.feeling,
    cap: capOf(settings?.cap, cap),
    decay: decayOf(settings?.decay, decay),
    lifespan: settings !== undefined && "lifespan" in settings ? lifespanOf(settings.lifespan, lifespan) : lifespan,
    builtin: true,
  }
  return { ...entry, changed: entry.cap !== cap || entry.decay !== decay || entry.lifespan !== lifespan }
}

export const entries = (config: Config | undefined): Entry[] => {
  const overrides = config?.overrides ?? {}
  const made = AffectCatalog.EMOTIONS.map((emotion) => builtin(emotion, overrides[emotion.id]))
  const taken = new Set(made.map((entry) => entry.id))
  for (const item of (config?.custom ?? []).slice(0, MAX_CUSTOM)) {
    const id = idOf(item.word ?? "")
    if (id === "" || taken.has(id)) continue
    taken.add(id)
    const fallback = AffectCatalog.custom(id)
    made.push({
      id,
      name: fallback.name,
      icon: typeof item.icon === "string" && item.icon.trim() !== "" ? item.icon.trim().slice(0, 16) : fallback.icon,
      word: fallback.feeling,
      cap: capOf(item.cap, DEFAULT_CAP),
      lifespan: "lifespan" in item ? lifespanOf(item.lifespan, CUSTOM_LIFESPAN) : CUSTOM_LIFESPAN,
      decay: decayOf(item.decay, CUSTOM_DECAY),
      builtin: false,
      changed: false,
    })
  }
  return made
}

const customDynamics = (entry: Entry): Dynamics => ({
  ...AffectDynamics.DEFAULT,
  layers: [
    { weight: 0.7, halfLife: entry.decay, clock: "tokens", phasic: true, idleHalfLife: entry.decay * 2 },
    { weight: 0.3, halfLife: entry.lifespan ?? AffectDynamics.LATCHED, clock: "wall", phasic: false },
  ],
})

export const dynamicsOf = (entry: Entry): Dynamics => {
  if (!entry.builtin) return customDynamics(entry)
  const base = AffectCatalog.resolve(entry.id).dynamics
  const decay = decayIn(base)
  const lifespan = lifespanIn(base)
  const decayRatio = entry.decay / decay
  const lifeRatio = entry.lifespan === null || lifespan === null ? 1 : entry.lifespan / lifespan
  return {
    ...base,
    layers: base.layers.map((layer) => {
      if (layer.phasic)
        return {
          ...layer,
          halfLife: layer.halfLife * decayRatio,
          ...(layer.idleHalfLife === undefined ? {} : { idleHalfLife: layer.idleHalfLife * decayRatio }),
        }
      if (entry.lifespan === null) return { ...layer, halfLife: AffectDynamics.LATCHED }
      return { ...layer, halfLife: Number.isFinite(layer.halfLife) ? layer.halfLife * lifeRatio : entry.lifespan }
    }),
  }
}

export const stimulusOf = (
  entry: Entry,
  grade: AffectSensitivity.Grade,
  input: { readonly subject?: string; readonly source: string },
): AffectEngine.Stimulus => ({
  emotion: entry.id,
  strength: 0,
  grade,
  cap: entry.cap,
  dynamics: dynamicsOf(entry),
  source: input.source,
  ...(input.subject === undefined || input.subject === "" ? {} : { subject: input.subject }),
})
