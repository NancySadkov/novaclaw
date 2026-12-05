export * as AffectEngine from "./engine"

import { AffectSensitivity } from "./sensitivity"
import { AffectCatalog, type Emotion } from "./catalog"
import { AffectCodec } from "./codec"
import { AffectDynamics, type Dynamics, type Level } from "./dynamics"

export interface Stimulus {
  readonly emotion: string
  readonly strength: number
  readonly subject?: string
  readonly source?: string
  readonly template?: string
  readonly pulse?: string
  readonly reflex?: string
  readonly reflexAt?: number
  readonly dynamics?: unknown
  readonly set?: number
  readonly lock?: boolean
  readonly part?: Target
  readonly fade?: number
  readonly closed?: boolean
  readonly scale?: number
  readonly realTime?: boolean
  readonly forget?: boolean
  readonly manual?: boolean
  readonly every?: number
  readonly halfLife?: number
  readonly grade?: AffectSensitivity.Grade
  readonly cap?: number
}

export type Part = AffectDynamics.Part

export type Target = Part | "cap" | "floor"

export interface Held {
  sharp?: number
  lingering?: number
}

export interface Budget {
  readonly share: number
  readonly window: number
}

export interface Instance {
  readonly emotion: string
  readonly subject: string
  source: string
  template?: string
  pulse?: string
  reflex?: string
  reflexAt: number
  dynamics: Dynamics
  level: Level
  phase: number
  aim: number
  lastFire: number
  fires: number
  bornAt: number
  reflexed: boolean
  wasActive: boolean
  rebound: number
  tokens: number
  cap: number
  floor: number
  scale: number
  realTime: boolean
  held?: Held
  grade?: AffectSensitivity.Grade
}

export interface State {
  readonly version: 1
  instances: Instance[]
  generated: number
  wallAt: number
  secondsPerToken: number
  allowance: number
  seed: number
  sensitivity: AffectSensitivity.Sensitivity
  budget: Budget
  mood: string
  cue: string
  closed: boolean
  cap: number
  scale: number
}

export interface Firing {
  readonly emotion: string
  readonly subjects: readonly string[]
  readonly intensity: number
  readonly text: string
  readonly first: boolean
  readonly reflexed: boolean
}

export interface Felt {
  readonly emotion: string
  readonly name: string
  readonly icon: string
  readonly subject: string
  readonly intensity: number
  readonly phasic: number
  readonly tonic: number
  readonly fires: number
  readonly latched: boolean
  readonly locked: boolean
  readonly sharpLocked: boolean
  readonly lingeringLocked: boolean
  readonly stings: boolean
  readonly lingers: boolean
  readonly tokens: number
  readonly cap: number
  readonly floor: number
  readonly fade: number
  readonly scale: number
  readonly realTime: boolean
  readonly perTrigger: number
  readonly every: number
  readonly interval: number | null
  readonly halfLife?: number | null
  readonly grade: AffectSensitivity.Grade
}

export const DEFAULT_BUDGET: Budget = { share: 0.2, window: 256 }
export const MAX_INSTANCES = 48
export const MAX_TICK_TOKENS = 4_096
export const CUE_GAIN = 0.9
export const MOOD_FLOOR = AffectCatalog.MOOD_FLOOR
export const DEFAULT_CAP = 0.2
export const DEFAULT_SCALE = 24
export const MAX_SCALE = 400
export const MIN_CAP = 0
export const MAX_EVERY = 100_000
export const MIN_HALF_LIFE_SECONDS = 1
export const MAX_HALF_LIFE_SECONDS = 100 * 365.25 * 24 * 3_600
export const MAX_FADE = 0.95

const unit = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback

export const create = (
  now: number,
  options: { sensitivity?: AffectSensitivity.Sensitivity; budget?: Budget; seed?: number; cap?: number; scale?: number } = {},
): State => ({
  version: 1,
  instances: [],
  generated: 0,
  wallAt: now,
  secondsPerToken: 0.05,
  allowance: DEFAULT_BUDGET.share * DEFAULT_BUDGET.window,
  seed: options.seed ?? (now % 2_147_483_647) + 1,
  sensitivity: options.sensitivity ?? AffectSensitivity.DEFAULT,
  budget: options.budget ?? DEFAULT_BUDGET,
  mood: "",
  cue: "",
  closed: false,
  cap: options.cap === undefined ? DEFAULT_CAP : Math.max(MIN_CAP, Math.min(1, options.cap)),
  scale: options.scale === undefined ? DEFAULT_SCALE : Math.max(1, Math.min(MAX_SCALE, Math.round(options.scale))),
})

const random = (state: State): number => {
  state.seed = (state.seed * 48_271) % 2_147_483_647
  return state.seed / 2_147_483_647
}

const emotionOf = (instance: Instance): Emotion => AffectCatalog.resolve(instance.emotion)

const subjectKey = (subject: string | undefined) => (subject ?? "").replace(/\s+/g, " ").trim().slice(0, 80)

export const find = (state: State, emotion: string, subject?: string): Instance | undefined => {
  const wanted = subjectKey(subject).toLowerCase()
  return state.instances.find((item) => item.emotion === emotion && item.subject.toLowerCase() === wanted)
}

export const gradeNow = (state: State, item: Instance): AffectSensitivity.Grade =>
  item.grade ?? AffectSensitivity.gradeOf(AffectDynamics.phasic(item.dynamics, item.level), state.sensitivity)

const partsOf = (item: Instance): readonly Part[] =>
  AffectDynamics.PARTS.filter((part) => AffectDynamics.hasPart(item.dynamics, part))

const frozen = (item: Instance): boolean => {
  const held = item.held
  return held !== undefined && partsOf(item).every((part) => held[part] !== undefined)
}

const limitStrength = (item: Instance) => {
  if (!AffectDynamics.hasPart(item.dynamics, "sharp")) return
  const strength = AffectDynamics.partOf(item.dynamics, item.level, "sharp")
  const kept = Math.max(item.floor, Math.min(item.cap, strength))
  if (kept !== strength) AffectDynamics.setPart(item.dynamics, item.level, "sharp", kept)
}

export const rateOf = (state: State, item: Instance): number =>
  AffectDynamics.phasic(item.dynamics, item.level) / Math.max(1, item.dynamics.minGap)

export const intervalOf = (state: State, item: Instance): number | null => {
  const rate = rateOf(state, item)
  if (rate <= 0) return null
  const share = Math.max(1e-9, state.budget.share)
  return Math.max(1, 1 / rate, Math.ceil(perTriggerOf(item, state.sensitivity, true) / share))
}

export const halfLifeOf = (item: Instance): number | null | undefined => {
  const lingering = item.dynamics.layers.find((layer) => !layer.phasic)
  if (lingering === undefined) return undefined
  return Number.isFinite(lingering.halfLife) ? lingering.halfLife : null
}

const withHalfLife = (dynamics: Dynamics, seconds: number): Dynamics => ({
  ...dynamics,
  layers: dynamics.layers.map((layer) =>
    layer.phasic
      ? layer
      : {
          ...layer,
          clock: "wall" as const,
          halfLife: Number.isFinite(seconds)
            ? Math.max(MIN_HALF_LIFE_SECONDS, Math.min(MAX_HALF_LIFE_SECONDS, seconds))
            : AffectDynamics.LATCHED,
        },
  ),
})

const pin = (item: Instance) => {
  const held = item.held
  if (held !== undefined)
    for (const part of AffectDynamics.PARTS) {
      const value = held[part]
      if (value !== undefined) AffectDynamics.setPart(item.dynamics, item.level, part, value)
    }
  limitStrength(item)
}

const capOf = (value: number) => Math.max(MIN_CAP, Math.min(1, value))

const advanceAll = (state: State, tokens: number, seconds: number) => {
  for (const item of state.instances) {
    AffectDynamics.advance(item.dynamics, item.level, tokens, seconds, {
      realTime: item.realTime,
      secondsPerToken: state.secondsPerToken,
    })
    pin(item)
  }
}

const scaleOf = (value: number) => Math.max(1, Math.min(MAX_SCALE, Math.round(value)))

export const idle = (state: State, now: number): void => {
  const seconds = Math.max(0, (now - state.wallAt) / 1_000)
  state.wallAt = Math.max(state.wallAt, now)
  if (seconds > 0) advanceAll(state, 0, seconds)
  settle(state)
}

export const fadeOf = (dynamics: Dynamics): number => Math.max(0, Math.min(1, 1 - dynamics.triggerGain))

const ensure = (state: State, emotion: Emotion, stimulus: Stimulus, now: number): Instance | undefined => {
  const existing = find(state, emotion.id, stimulus.subject)
  if (existing !== undefined) return existing
  if (state.closed && stimulus.manual !== true) return undefined
  if (state.instances.length >= MAX_INSTANCES) return undefined
  const dynamics = AffectDynamics.merged(emotion.dynamics, stimulus.dynamics)
  const created: Instance = {
    emotion: emotion.id,
    subject: subjectKey(stimulus.subject),
    source: stimulus.source ?? "",
    reflexAt: emotion.reflexAt,
    dynamics,
    level: AffectDynamics.fresh(dynamics),
    phase: 0,
    aim: 1,
    lastFire: Number.NEGATIVE_INFINITY,
    fires: 0,
    bornAt: now,
    reflexed: false,
    wasActive: false,
    rebound: 0,
    tokens: 0,
    cap: stimulus.cap === undefined || !Number.isFinite(stimulus.cap) ? state.cap : capOf(stimulus.cap),
    floor: 0,
    scale: state.scale,
    realTime: false,
  }
  state.instances.push(created)
  return created
}

export const hold = (
  state: State,
  input: {
    readonly emotion: string
    readonly subject?: string
    readonly level?: number
    readonly lock?: boolean
    readonly part?: Target
    readonly fade?: number
    readonly scale?: number
    readonly realTime?: boolean
    readonly every?: number
    readonly halfLife?: number
  },
  now: number,
): Instance | undefined => {
  idle(state, now)
  const emotion = AffectCatalog.resolve(input.emotion)
  const level = input.level === undefined ? undefined : unit(input.level, 0)
  const existing = find(state, emotion.id, input.subject)
  if (existing === undefined && (level ?? 0) === 0 && input.lock !== true) return undefined
  const instance =
    existing ??
    ensure(
      state,
      emotion,
      { emotion: emotion.id, strength: level ?? 0, manual: true, ...(input.subject === undefined ? {} : { subject: input.subject }) },
      now,
    )
  if (instance === undefined) return undefined
  if (input.fade !== undefined)
    instance.dynamics = { ...instance.dynamics, triggerGain: 1 - Math.max(0, Math.min(MAX_FADE, input.fade)) }
  if (input.scale !== undefined) instance.scale = scaleOf(input.scale)
  if (input.realTime !== undefined) instance.realTime = input.realTime
  if (input.every !== undefined && Number.isFinite(input.every))
    instance.dynamics = { ...instance.dynamics, minGap: Math.max(1, Math.min(MAX_EVERY, Math.round(input.every))) }
  if (input.halfLife !== undefined) instance.dynamics = withHalfLife(instance.dynamics, input.halfLife)
  if (input.part === "cap" || input.part === "floor") {
    if (level !== undefined && input.part === "cap") {
      instance.cap = capOf(level)
      instance.floor = Math.min(instance.floor, instance.cap)
    }
    if (level !== undefined && input.part === "floor") {
      instance.floor = Math.max(0, Math.min(1, level))
      instance.cap = Math.max(instance.cap, instance.floor)
    }
    limitStrength(instance)
    rehold(instance)
  } else {
    if (level !== undefined) {
      if (input.part === undefined) AffectDynamics.setTo(instance.dynamics, instance.level, level)
      else AffectDynamics.setPart(instance.dynamics, instance.level, input.part, level)
      limitStrength(instance)
      if (input.part !== "lingering" && level > 0)
        instance.grade = AffectSensitivity.gradeOf(AffectDynamics.phasic(instance.dynamics, instance.level), state.sensitivity)
    }
    const held: Held = { ...instance.held }
    for (const part of input.part === undefined ? partsOf(instance) : [input.part]) {
      const keep = input.lock ?? instance.held?.[part] !== undefined
      if (keep) held[part] = AffectDynamics.partOf(instance.dynamics, instance.level, part)
      else delete held[part]
    }
    if (held.sharp === undefined && held.lingering === undefined) delete instance.held
    else instance.held = held
  }
  if (AffectDynamics.intensity(instance.dynamics, instance.level) > instance.dynamics.threshold) instance.reflexed = false
  settle(state)
  return instance
}

const steers = (stimulus: Stimulus) =>
  stimulus.every !== undefined ||
  stimulus.halfLife !== undefined ||
  stimulus.set !== undefined ||
  stimulus.lock !== undefined ||
  stimulus.fade !== undefined ||
  stimulus.part !== undefined ||
  stimulus.scale !== undefined ||
  stimulus.realTime !== undefined

const rehold = (item: Instance) => {
  const held = item.held
  if (held === undefined) return
  for (const part of AffectDynamics.PARTS)
    if (held[part] !== undefined) held[part] = AffectDynamics.partOf(item.dynamics, item.level, part)
}

export const forget = (state: State, emotion: string, subject?: string): boolean => {
  const target = find(state, emotion, subject)
  if (target === undefined) return false
  state.instances = state.instances.filter((item) => item !== target)
  return true
}

export const stimulate = (state: State, stimulus: Stimulus, now: number): Instance | undefined => {
  if (stimulus.forget === true) {
    idle(state, now)
    forget(state, AffectCatalog.resolve(stimulus.emotion).id, stimulus.subject)
    return undefined
  }
  if (stimulus.closed !== undefined) {
    idle(state, now)
    state.closed = stimulus.closed
    return undefined
  }
  if (steers(stimulus)) {
    return hold(
      state,
      {
        emotion: stimulus.emotion,
        ...(stimulus.set === undefined ? {} : { level: stimulus.set }),
        ...(stimulus.fade === undefined ? {} : { fade: stimulus.fade }),
        ...(stimulus.scale === undefined ? {} : { scale: stimulus.scale }),
        ...(stimulus.realTime === undefined ? {} : { realTime: stimulus.realTime }),
        ...(stimulus.every === undefined ? {} : { every: stimulus.every }),
        ...(stimulus.halfLife === undefined ? {} : { halfLife: stimulus.halfLife }),
        ...(stimulus.subject === undefined ? {} : { subject: stimulus.subject }),
        ...(stimulus.lock === undefined ? {} : { lock: stimulus.lock }),
        ...(stimulus.part === undefined ? {} : { part: stimulus.part }),
      },
      now,
    )
  }
  idle(state, now)
  const emotion = AffectCatalog.resolve(stimulus.emotion)
  const strength = Number.isFinite(stimulus.strength) ? Math.max(-1, Math.min(1, stimulus.strength)) : 0
  if (strength === 0 && stimulus.grade === undefined) return undefined
  if (strength < 0) {
    const existing = find(state, emotion.id, stimulus.subject)
    if (existing === undefined || (frozen(existing) && stimulus.manual !== true)) return existing
    AffectDynamics.soothe(existing.dynamics, existing.level, -strength)
    if (stimulus.manual === true) rehold(existing)
    pin(existing)
    return existing
  }
  const instance = ensure(state, emotion, stimulus, now)
  if (instance === undefined) return undefined
  if (stimulus.dynamics !== undefined) {
    instance.dynamics = AffectDynamics.merged(instance.dynamics, stimulus.dynamics)
    AffectDynamics.recap(instance.dynamics, instance.level)
  }
  if (stimulus.source !== undefined) instance.source = stimulus.source
  if (stimulus.template !== undefined) instance.template = stimulus.template
  if (stimulus.pulse !== undefined) instance.pulse = stimulus.pulse
  if (stimulus.reflex !== undefined) instance.reflex = stimulus.reflex
  if (stimulus.reflexAt !== undefined) instance.reflexAt = unit(stimulus.reflexAt, instance.reflexAt)
  if (frozen(instance) && stimulus.manual !== true) return instance
  if (stimulus.grade !== undefined) {
    const target = AffectSensitivity.strengthOf(stimulus.grade, state.sensitivity)
    if (AffectDynamics.hasPart(instance.dynamics, "sharp"))
      AffectDynamics.setPart(
        instance.dynamics,
        instance.level,
        "sharp",
        Math.max(target, AffectDynamics.partOf(instance.dynamics, instance.level, "sharp")),
      )
    if (AffectDynamics.hasPart(instance.dynamics, "lingering"))
      AffectDynamics.setPart(instance.dynamics, instance.level, "lingering", 1)
    instance.grade = stimulus.grade
    if (stimulus.manual === true) rehold(instance)
    pin(instance)
    instance.phase = Math.max(instance.phase, instance.aim)
    instance.reflexed = false
    return instance
  }
  const sensitivity = instance.level.sensitivity
  const rise = AffectDynamics.stimulate(instance.dynamics, instance.level, strength)
  if (stimulus.manual === true) rehold(instance)
  pin(instance)
  if (rise > 0) instance.phase = Math.max(instance.phase, instance.aim)
  if (rise > 0) instance.grade = AffectSensitivity.gradeOf(AffectDynamics.phasic(instance.dynamics, instance.level), state.sensitivity)
  if (rise > 0.2) instance.reflexed = false
  if (emotion.opponent !== undefined)
    instance.rebound = Math.min(1, instance.rebound + emotion.opponent.share * strength * (2 - sensitivity))
  return instance
}

export const remind = (state: State, text: string, now: number): number => {
  idle(state, now)
  const lower = text.toLowerCase()
  let reminded = 0
  for (const item of state.instances) {
    if (item.subject.length < 3) continue
    const escaped = item.subject.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    if (!new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "u").test(lower)) continue
    const tonic = AffectDynamics.tonic(item.dynamics, item.level)
    if (tonic < item.dynamics.threshold || frozen(item)) continue
    AffectDynamics.spike(item.dynamics, item.level, Math.min(1, CUE_GAIN * tonic))
    pin(item)
    reminded++
  }
  return reminded
}

const settle = (state: State) => {
  const rebounds: Stimulus[] = []
  for (const item of state.instances) {
    const active = AffectDynamics.phasic(item.dynamics, item.level) > item.dynamics.threshold
    if (!frozen(item) && item.wasActive && !active && item.rebound > 0) {
      const opponent = emotionOf(item).opponent
      if (opponent !== undefined)
        rebounds.push({ emotion: opponent.emotion, strength: item.rebound, subject: item.subject, source: item.source })
      item.rebound = 0
    }
    item.wasActive = active
  }
  for (const rebound of rebounds) {
    const emotion = AffectCatalog.resolve(rebound.emotion)
    const instance = ensure(state, emotion, rebound, state.wallAt)
    if (instance !== undefined && !frozen(instance)) {
      AffectDynamics.stimulate(instance.dynamics, instance.level, rebound.strength)
      pin(instance)
    }
  }
}

const reserveOf = (state: State) => state.budget.share * state.budget.window

const earn = (state: State) => {
  state.allowance = Math.min(reserveOf(state), state.allowance + state.budget.share)
}


const accumulate = (state: State, item: Instance, seconds: number) => {
  const rate = rateOf(state, item)
  if (rate <= 0) {
    item.phase = 0
    return
  }
  const step = item.dynamics.timing === "real" ? rate * seconds : rate
  if (item.dynamics.pattern === "poisson") {
    if (random(state) < 1 - Math.exp(-step)) item.phase = Math.max(item.phase, item.aim)
    return
  }
  item.phase = Math.min(item.aim + 1, item.phase + step)
}

const encodeOf = (state: State, group: readonly Instance[], codec: AffectCodec.Codec, now: number) => {
  const lead = group[0]!
  const emotion = emotionOf(lead)
  const intensity = Math.max(...group.map((item) => AffectDynamics.intensity(item.dynamics, item.level)))
  const first = group.some((item) => item.fires === 0)
  const reflexed = lead.reflexed === false && intensity >= lead.reflexAt && (lead.reflex ?? emotion.reflex) !== undefined
  const text = codec.encode({
    emotion,
    intensity,
    subjects: group.map((item) => item.subject).filter((subject) => subject !== ""),
    source: lead.source,
    elapsedSeconds: (now - lead.bornAt) / 1_000,
    count: lead.fires + 1,
    first,
    ...(lead.template === undefined ? {} : { template: lead.template }),
    ...(lead.pulse === undefined ? {} : { pulse: lead.pulse }),
    ...(reflexed ? { reflex: lead.reflex ?? emotion.reflex } : {}),
    budget: budgetOf(lead),
    grade: AffectSensitivity.gradeOf(AffectDynamics.phasic(lead.dynamics, lead.level), state.sensitivity),
  })
  return { emotion, intensity, text, first, reflexed }
}

export const budgetOf = (item: Instance): number =>
  Math.max(1, Math.round(AffectDynamics.phasic(item.dynamics, item.level) * item.scale))

const perTriggerOf = (item: Instance, sensitivity: AffectSensitivity.Sensitivity = AffectSensitivity.DEFAULT, later = false): number => {
  const emotion = emotionOf(item)
  return AffectCodec.costOf(
    AffectCodec.text.encode({
      emotion,
      intensity: AffectDynamics.intensity(item.dynamics, item.level),
      subjects: item.subject === "" ? [] : [item.subject],
      source: item.source,
      elapsedSeconds: later ? 120 : 0,
      count: item.fires + (later ? 2 : 1),
      first: !later && item.fires === 0,
      ...(item.template === undefined ? {} : { template: item.template }),
      ...(item.pulse === undefined ? {} : { pulse: item.pulse }),
      budget: budgetOf(item),
      grade: AffectSensitivity.gradeOf(AffectDynamics.phasic(item.dynamics, item.level), sensitivity),
    }),
  )
}

export const tick = (
  state: State,
  input: { readonly tokens: number; readonly now: number; readonly codec?: AffectCodec.Codec },
): Firing[] => {
  const tokens = Math.max(0, Math.min(MAX_TICK_TOKENS, Math.round(input.tokens)))
  const seconds = Math.max(0, (input.now - state.wallAt) / 1_000)
  state.wallAt = Math.max(state.wallAt, input.now)
  if (tokens === 0) {
    if (seconds > 0) advanceAll(state, 0, seconds)
    settle(state)
    return []
  }
  if (seconds > 0) state.secondsPerToken = state.secondsPerToken * 0.8 + (seconds / tokens) * 0.2
  const perToken = seconds / tokens
  const codec = input.codec ?? AffectCodec.text
  const firings: Firing[] = []
  for (let step = 0; step < tokens; step++) {
    state.generated++
    earn(state)
    advanceAll(state, 1, perToken)
    const due: Instance[] = []
    for (const item of state.instances) {
      accumulate(state, item, perToken)
      if (item.phase >= item.aim && state.generated - item.lastFire >= 1 && rateOf(state, item) > 0) due.push(item)
    }
    if (due.length === 0) continue
    due.sort((a, b) => AffectDynamics.intensity(b.dynamics, b.level) - AffectDynamics.intensity(a.dynamics, a.level))
    const groups = new Map<string, Instance[]>()
    for (const item of due) groups.set(item.emotion, [...(groups.get(item.emotion) ?? []), item])
    for (const group of groups.values()) {
      const encoded = encodeOf(state, group, codec, input.now)
      const cost = AffectCodec.costOf(encoded.text)
      if (cost > state.allowance && state.allowance < reserveOf(state)) continue
      state.allowance -= cost
      for (const item of group) {
        item.phase = Math.max(0, item.phase - item.aim)
        item.aim = item.dynamics.pattern === "jitter" ? 0.5 + random(state) : 1
        item.lastFire = state.generated
        item.fires++
        item.tokens += cost / group.length
        if (encoded.reflexed) item.reflexed = true
        AffectDynamics.fired(item.dynamics, item.level)
        pin(item)
      }
      firings.push({
        emotion: encoded.emotion.id,
        subjects: group.map((item) => item.subject).filter((subject) => subject !== ""),
        intensity: encoded.intensity,
        text: encoded.text,
        first: encoded.first,
        reflexed: encoded.reflexed,
      })
    }
  }
  settle(state)
  return firings
}

export const felt = (state: State): Felt[] =>
  state.instances
    .map((item) => {
      const emotion = emotionOf(item)
      return {
        emotion: emotion.id,
        name: emotion.name,
        icon: emotion.icon,
        subject: item.subject,
        intensity: AffectDynamics.intensity(item.dynamics, item.level),
        phasic: AffectDynamics.phasic(item.dynamics, item.level),
        tonic: AffectDynamics.tonic(item.dynamics, item.level),
        fires: item.fires,
        latched: AffectDynamics.latched(item.dynamics, item.level),
        locked: frozen(item),
        sharpLocked: item.held?.sharp !== undefined,
        lingeringLocked: item.held?.lingering !== undefined,
        stings: AffectDynamics.hasPart(item.dynamics, "sharp"),
        lingers: AffectDynamics.hasPart(item.dynamics, "lingering"),
        tokens: Math.round(item.tokens),
        cap: item.cap,
        floor: item.floor,
        fade: fadeOf(item.dynamics),
        scale: item.scale,
        realTime: item.realTime,
        perTrigger: perTriggerOf(item, state.sensitivity),
        every: item.dynamics.minGap,
        interval: intervalOf(state, item),
        ...(halfLifeOf(item) === undefined ? {} : { halfLife: halfLifeOf(item) }),
        grade: gradeNow(state, item),
      }
    })
    .sort((a, b) => b.intensity - a.intensity)

export const moodLine = (state: State): string => {
  const lingering = felt(state).filter(
    (item) => item.tonic >= MOOD_FLOOR && item.phasic <= AffectCatalog.resolve(item.emotion).dynamics.threshold,
  )
  return AffectCatalog.moodSentence(
    lingering.slice(0, 4).map((item) => AffectCatalog.moodPart(item.emotion, item.subject, item.grade)),
  )
}

export const moodChange = (state: State, now: number): string | undefined => {
  idle(state, now)
  const line = moodLine(state)
  if (line === state.mood) return undefined
  state.mood = line
  return line
}

export const serialize = (state: State): string => JSON.stringify(state)

const heldOf = (raw: unknown, dynamics: Dynamics): Held | undefined => {
  const parts = AffectDynamics.PARTS.filter((part) => AffectDynamics.hasPart(dynamics, part))
  const held: Held = {}
  if (typeof raw === "number" && Number.isFinite(raw))
    for (const part of parts) held[part] = unit(raw, 0) * AffectDynamics.shareOf(dynamics, part)
  else if (typeof raw === "object" && raw !== null)
    for (const part of parts) {
      const value = (raw as Record<string, unknown>)[part]
      if (typeof value === "number" && Number.isFinite(value)) held[part] = unit(value, 0)
    }
  return held.sharp === undefined && held.lingering === undefined ? undefined : held
}

export const restore = (raw: string | undefined, now: number): State => {
  if (raw === undefined || raw === "") return create(now)
  try {
    const parsed = JSON.parse(raw) as Partial<State>
    if (parsed.version !== 1 || !Array.isArray(parsed.instances)) return create(now)
    const base = create(now)
    return {
      ...base,
      ...parsed,
      version: 1,
      mood: typeof parsed.mood === "string" ? parsed.mood : "",
      cue: typeof parsed.cue === "string" ? parsed.cue : "",
      closed: parsed.closed === true,
      cap: typeof parsed.cap === "number" && Number.isFinite(parsed.cap) ? capOf(parsed.cap) : DEFAULT_CAP,
      scale: typeof parsed.scale === "number" && Number.isFinite(parsed.scale) ? scaleOf(parsed.scale) : DEFAULT_SCALE,
      sensitivity: AffectSensitivity.of((parsed as { sensitivity?: unknown }).sensitivity),
      budget: parsed.budget ?? DEFAULT_BUDGET,
      allowance: typeof parsed.allowance === "number" && Number.isFinite(parsed.allowance) ? parsed.allowance : reserveOf(base),
      instances: parsed.instances.map((item) => {
        const emotion = AffectCatalog.resolve(String(item.emotion))
        const known = typeof item.cap === "number" && Number.isFinite(item.cap)
        const merged = AffectDynamics.merged(emotion.dynamics, item.dynamics)
        const dynamics = known ? merged : { ...merged, ceiling: emotion.dynamics.ceiling }
        const unlocked = (item as { capLocked?: unknown }).capLocked === false
        const cap = unlocked ? 1 : known ? capOf(item.cap) : DEFAULT_CAP
        const amounts = Array.isArray(item.level?.amounts) ? item.level.amounts.map((value) => Number(value) || 0) : []
        const { held, capLocked: _, ...rest } = item as typeof item & { capLocked?: unknown }
        const kept = heldOf(held as unknown, dynamics)
        return {
          ...rest,
          tokens: typeof item.tokens === "number" && Number.isFinite(item.tokens) ? Math.max(0, item.tokens) : 0,
          cap,
          floor: typeof item.floor === "number" && Number.isFinite(item.floor) ? Math.max(0, Math.min(cap, item.floor)) : 0,
          scale: typeof item.scale === "number" && Number.isFinite(item.scale) ? scaleOf(item.scale) : DEFAULT_SCALE,
          realTime: item.realTime === true,
          ...(kept === undefined ? {} : { held: kept }),
          lastFire: typeof item.lastFire === "number" ? item.lastFire : Number.NEGATIVE_INFINITY,
          dynamics,
          level: {
            amounts: dynamics.layers.map((_, index) => amounts[index] ?? 0),
            sensitivity: unit(item.level?.sensitivity, 1),
          },
        }
      }),
    }
  } catch {
    return create(now)
  }
}
