export * as JhBudget from "./budget"


import type { JhStep } from "./step"

export const RETRY_BUDGET = { trivial: 1, moderate: 2, hard: 3 } as const

const RANK: Record<JhStep.DifficultyPrior, number> = { trivial: 0, moderate: 1, hard: 2 }

export interface Telemetry {
  readonly attempts: number
  readonly verifierFails: number
  readonly parseFails: number
}
export const emptyTelemetry: Telemetry = { attempts: 0, verifierFails: 0, parseFails: 0 }

export function observedDifficulty(t: Telemetry): JhStep.DifficultyPrior {
  if (t.verifierFails >= 2 || t.parseFails >= 2) return "hard"
  if (t.verifierFails === 1 || t.parseFails === 1) return "moderate"
  return "trivial"
}

export function budgetFor(prior: JhStep.DifficultyPrior | undefined, t: Telemetry): number {
  const observed = observedDifficulty(t)
  const seeded = prior ?? "moderate"
  const harder = RANK[seeded] >= RANK[observed] ? seeded : observed
  return RETRY_BUDGET[harder]
}

export interface Staircase {
  readonly level: number
  readonly stepSize: number
  readonly lastPassed: boolean | undefined
  readonly reversals: ReadonlyArray<number>
}

export function staircaseInit(start: number, stepSize: number): Staircase {
  return { level: start, stepSize, lastPassed: undefined, reversals: [] }
}

export function staircaseUpdate(s: Staircase, passed: boolean): Staircase {
  const flip = s.lastPassed !== undefined && s.lastPassed !== passed
  const reversals = flip ? [...s.reversals, s.level] : s.reversals
  const level = passed ? s.level + s.stepSize : Math.max(1, s.level - s.stepSize)
  return { level, stepSize: s.stepSize, lastPassed: passed, reversals }
}

export function staircaseEstimate(s: Staircase): number | undefined {
  if (s.reversals.length < 2) return undefined
  const last = s.reversals.slice(-6)
  return last.reduce((a, b) => a + b, 0) / last.length
}

export interface SplitTrigger {
  readonly cardinality: number
  readonly density: number
  readonly margin: number
}
export const DEFAULT_TRIGGER: SplitTrigger = { cardinality: 8, density: 12, margin: 1 }

export function shouldForceSplit(trigger: SplitTrigger, measured: { cardinality: number; density: number }): boolean {
  return (
    measured.cardinality > trigger.cardinality - trigger.margin || measured.density > trigger.density - trigger.margin
  )
}
