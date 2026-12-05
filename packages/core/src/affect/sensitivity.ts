export * as AffectSensitivity from "./sensitivity"

export const GRADES = ["faint", "mild", "clear", "strong", "overwhelming"] as const
export type Grade = (typeof GRADES)[number]

export interface Sensitivity {
  readonly faint: number
  readonly clear: number
  readonly overwhelming: number
}

export const MIN_STRENGTH = 1e-4
export const DEFAULT: Sensitivity = { faint: 0.01, clear: 0.1, overwhelming: 1 }

const bounded = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(MIN_STRENGTH, Math.min(1, value)) : fallback

export const of = (raw: unknown): Sensitivity => {
  const item = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  const faint = bounded(item["faint"], DEFAULT.faint)
  const overwhelming = Math.max(faint, bounded(item["overwhelming"], DEFAULT.overwhelming))
  const clear = Math.max(faint, Math.min(overwhelming, bounded(item["clear"], DEFAULT.clear)))
  return { faint, clear, overwhelming }
}

export const isGrade = (value: unknown): value is Grade => typeof value === "string" && (GRADES as readonly string[]).includes(value)

export const points = (sensitivity: Sensitivity): Record<Grade, number> => ({
  faint: sensitivity.faint,
  mild: Math.sqrt(sensitivity.faint * sensitivity.clear),
  clear: sensitivity.clear,
  strong: Math.sqrt(sensitivity.clear * sensitivity.overwhelming),
  overwhelming: sensitivity.overwhelming,
})

export const strengthOf = (grade: Grade, sensitivity: Sensitivity): number => points(sensitivity)[grade]

export const gradeOf = (strength: number, sensitivity: Sensitivity): Grade => {
  if (!(strength > 0)) return "faint"
  const at = Math.log(strength)
  const all = points(sensitivity)
  let best: Grade = "faint"
  let distance = Number.POSITIVE_INFINITY
  for (const grade of GRADES) {
    const gap = Math.abs(Math.log(all[grade]) - at)
    if (gap < distance) {
      best = grade
      distance = gap
    }
  }
  return best
}
