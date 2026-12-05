export * as AffectDynamics from "./dynamics"

export type Clock = "tokens" | "wall"

export interface Layer {
  readonly weight: number
  readonly halfLife: number
  readonly clock: Clock
  readonly phasic: boolean
  readonly idleHalfLife?: number
}

export type Timing = "model" | "real"
export type Pattern = "steady" | "jitter" | "poisson"

export interface Dynamics {
  readonly layers: readonly Layer[]
  readonly threshold: number
  readonly gamma: number
  readonly ceiling: number
  readonly habituation: number
  readonly recoverySeconds: number
  readonly triggerGain: number
  readonly minGap: number
  readonly timing: Timing
  readonly pattern: Pattern
}

export const LATCHED = Number.POSITIVE_INFINITY

export const DEFAULT: Dynamics = {
  layers: [
    { weight: 0.75, halfLife: 60, clock: "tokens", phasic: true, idleHalfLife: 120 },
    { weight: 0.25, halfLife: 100, clock: "wall", phasic: false },
  ],
  threshold: 0.05,
  gamma: 1.5,
  ceiling: 1,
  habituation: 0.85,
  recoverySeconds: 120,
  triggerGain: 0.85,
  minGap: 16,
  timing: "model",
  pattern: "steady",
}

export interface Level {
  readonly amounts: number[]
  sensitivity: number
}

const clamp01 = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0)

export const probOr = (level: number, strength: number): number => 1 - (1 - clamp01(level)) * (1 - clamp01(strength))

export const fresh = (dynamics: Dynamics): Level => ({ amounts: dynamics.layers.map(() => 0), sensitivity: 1 })

const summed = (dynamics: Dynamics, level: Level, pick: (layer: Layer) => boolean) =>
  Math.min(
    dynamics.ceiling,
    dynamics.layers.reduce((total, layer, index) => (pick(layer) ? total + (level.amounts[index] ?? 0) : total), 0),
  )

export const intensity = (dynamics: Dynamics, level: Level): number => summed(dynamics, level, () => true)
export const phasic = (dynamics: Dynamics, level: Level): number => summed(dynamics, level, (layer) => layer.phasic)
export const tonic = (dynamics: Dynamics, level: Level): number => summed(dynamics, level, (layer) => !layer.phasic)

const capAt = (dynamics: Dynamics, level: Level, ceiling: number) => {
  const total = dynamics.layers.reduce((sum, _, index) => sum + (level.amounts[index] ?? 0), 0)
  if (total <= ceiling || total <= 0) return
  const ratio = ceiling / total
  for (let index = 0; index < level.amounts.length; index++) level.amounts[index] = level.amounts[index]! * ratio
}

export const recap = (dynamics: Dynamics, level: Level): void => capAt(dynamics, level, dynamics.ceiling)

export const stimulate = (dynamics: Dynamics, level: Level, strength: number): number => {
  if (strength < 0) return soothe(dynamics, level, -strength)
  const effective = clamp01(strength * level.sensitivity)
  const before = intensity(dynamics, level)
  const rise = Math.max(0, probOr(before, effective) - before)
  const weights = dynamics.layers.reduce((sum, layer) => sum + layer.weight, 0)
  if (weights > 0)
    dynamics.layers.forEach((layer, index) => {
      level.amounts[index] = (level.amounts[index] ?? 0) + (rise * layer.weight) / weights
    })
  capAt(dynamics, level, dynamics.ceiling)
  level.sensitivity = clamp01(level.sensitivity * dynamics.habituation)
  return rise
}

export const setTo = (dynamics: Dynamics, level: Level, value: number): void => {
  const target = Math.min(dynamics.ceiling, clamp01(value))
  const weights = dynamics.layers.reduce((sum, layer) => sum + layer.weight, 0)
  dynamics.layers.forEach((layer, index) => {
    level.amounts[index] = weights > 0 ? (target * layer.weight) / weights : 0
  })
}

export type Part = "sharp" | "lingering"

export const PARTS: readonly Part[] = ["sharp", "lingering"]

const inPart = (layer: Layer, part: Part) => (part === "sharp" ? layer.phasic : !layer.phasic)

export const hasPart = (dynamics: Dynamics, part: Part): boolean =>
  dynamics.layers.some((layer) => inPart(layer, part) && layer.weight > 0)

export const partOf = (dynamics: Dynamics, level: Level, part: Part): number =>
  part === "sharp" ? phasic(dynamics, level) : tonic(dynamics, level)

export const shareOf = (dynamics: Dynamics, part: Part): number => {
  const total = dynamics.layers.reduce((sum, layer) => sum + layer.weight, 0)
  const mine = dynamics.layers.reduce((sum, layer) => (inPart(layer, part) ? sum + layer.weight : sum), 0)
  return total > 0 ? mine / total : 0
}

export const setPart = (dynamics: Dynamics, level: Level, part: Part, value: number): void => {
  const target = Math.min(dynamics.ceiling, clamp01(value))
  const weights = dynamics.layers.reduce((sum, layer) => (inPart(layer, part) ? sum + layer.weight : sum), 0)
  if (weights <= 0) return
  dynamics.layers.forEach((layer, index) => {
    if (inPart(layer, part)) level.amounts[index] = (target * layer.weight) / weights
  })
}

export const soothe = (dynamics: Dynamics, level: Level, strength: number): number => {
  const before = intensity(dynamics, level)
  const keep = 1 - clamp01(strength)
  for (let index = 0; index < level.amounts.length; index++) level.amounts[index] = level.amounts[index]! * keep
  return intensity(dynamics, level) - before
}

export const spike = (dynamics: Dynamics, level: Level, strength: number): void => {
  const index = dynamics.layers.findIndex((layer) => layer.phasic)
  if (index < 0) return
  level.amounts[index] = probOr(level.amounts[index] ?? 0, strength)
  capAt(dynamics, level, dynamics.ceiling)
}

export const advance = (
  dynamics: Dynamics,
  level: Level,
  tokens: number,
  seconds: number,
  clock: { readonly realTime?: boolean; readonly secondsPerToken?: number } = {},
): void => {
  dynamics.layers.forEach((layer, index) => {
    let keep = 1
    if (layer.clock === "wall") {
      if (seconds > 0 && Number.isFinite(layer.halfLife) && layer.halfLife > 0) keep *= 2 ** (-seconds / layer.halfLife)
    } else if (clock.realTime === true) {
      const halfLife = layer.idleHalfLife ?? layer.halfLife * (clock.secondsPerToken ?? 0.05)
      if (seconds > 0 && Number.isFinite(halfLife) && halfLife > 0) keep *= 2 ** (-seconds / halfLife)
    } else if (tokens > 0 && Number.isFinite(layer.halfLife) && layer.halfLife > 0) keep *= 2 ** (-tokens / layer.halfLife)
    if (keep < 1) level.amounts[index] = (level.amounts[index] ?? 0) * keep
  })
  if (seconds > 0 && level.sensitivity < 1 && dynamics.recoverySeconds > 0)
    level.sensitivity = 1 - (1 - level.sensitivity) * 2 ** (-seconds / dynamics.recoverySeconds)
}

export const fired = (dynamics: Dynamics, level: Level): void => {
  if (dynamics.triggerGain === 1) return
  dynamics.layers.forEach((layer, index) => {
    if (layer.phasic) level.amounts[index] = (level.amounts[index] ?? 0) * dynamics.triggerGain
  })
  capAt(dynamics, level, dynamics.ceiling)
}

export const drive = (dynamics: Dynamics, level: Level): number => {
  const value = phasic(dynamics, level)
  if (value <= dynamics.threshold) return 0
  return ((value - dynamics.threshold) / (1 - dynamics.threshold)) ** dynamics.gamma
}

export const latched = (dynamics: Dynamics, level: Level): boolean =>
  dynamics.layers.some((layer, index) => !Number.isFinite(layer.halfLife) && (level.amounts[index] ?? 0) > 0)

const positive = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback
const unit = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? clamp01(value) : fallback

const layerOf = (raw: unknown): Layer | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined
  const item = raw as Record<string, unknown>
  const halfLife =
    item["halfLife"] === null || item["halfLife"] === "latched" ? LATCHED : positive(item["halfLife"], Number.NaN)
  if (Number.isNaN(halfLife)) return undefined
  const idle = positive(item["idleHalfLife"], Number.NaN)
  return {
    weight: positive(item["weight"], 1),
    halfLife,
    clock: item["clock"] === "wall" ? "wall" : "tokens",
    phasic: item["phasic"] !== false,
    ...(Number.isNaN(idle) ? {} : { idleHalfLife: idle }),
  }
}

export const merged = (base: Dynamics, raw: unknown): Dynamics => {
  if (typeof raw !== "object" || raw === null) return base
  const item = raw as Record<string, unknown>
  const layers = Array.isArray(item["layers"])
    ? item["layers"].map(layerOf).filter((layer): layer is Layer => layer !== undefined)
    : []
  return {
    layers: layers.length > 0 ? layers : base.layers,
    threshold: unit(item["threshold"], base.threshold),
    gamma: positive(item["gamma"], base.gamma),
    ceiling: unit(item["ceiling"], base.ceiling) || base.ceiling,
    habituation: unit(item["habituation"], base.habituation),
    recoverySeconds: positive(item["recoverySeconds"], base.recoverySeconds),
    triggerGain: positive(item["triggerGain"], base.triggerGain),
    minGap: Math.max(1, Math.round(positive(item["minGap"], base.minGap))),
    timing: item["timing"] === "real" ? "real" : item["timing"] === "model" ? "model" : base.timing,
    pattern:
      item["pattern"] === "jitter" || item["pattern"] === "poisson" || item["pattern"] === "steady"
        ? item["pattern"]
        : base.pattern,
  }
}

export const halfLifeLayers = (input: {
  readonly halfLifeTokens?: number
  readonly lingerSeconds?: number
  readonly linger?: number
}): readonly Layer[] => {
  const linger = unit(input.linger, 0.25)
  const layers: Layer[] = [
    { weight: 1 - linger, halfLife: positive(input.halfLifeTokens, 60), clock: "tokens", phasic: true, idleHalfLife: 120 },
  ]
  if (linger > 0) layers.push({ weight: linger, halfLife: positive(input.lingerSeconds, 100), clock: "wall", phasic: false })
  return layers
}
