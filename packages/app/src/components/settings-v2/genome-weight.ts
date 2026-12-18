export const WEIGHT_LEAST = 0.1
export const WEIGHT_MOST = 10

export type WeightPlan =
  | { readonly kind: "empty" }
  | { readonly kind: "single"; readonly total: number }
  | { readonly kind: "whole"; readonly count: number; readonly times: number; readonly total: number }
  | { readonly kind: "part"; readonly count: number; readonly picked: number; readonly left: number }
  | { readonly kind: "mixed"; readonly count: number; readonly times: number; readonly picked: number; readonly total: number }

export const weightPlan = (count: number, weight: number): WeightPlan => {
  if (count === 0) return { kind: "empty" }
  const times = Math.floor(weight)
  const picked = Math.round((weight - times) * count)
  const total = Math.max(times * count + picked, 1)
  if (count === 1) return { kind: "single", total }
  if (times === 0) return { kind: "part", count, picked: total, left: count - total }
  if (picked === 0) return { kind: "whole", count, times, total }
  return { kind: "mixed", count, times, picked, total }
}

export const weightTotal = (count: number, weight: number): number => {
  const plan = weightPlan(count, weight)
  return plan.kind === "empty" ? 0 : plan.kind === "part" ? plan.picked : plan.total
}

export type NumberEntry =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly reason: "notNumber" | "outside"; readonly typed: string; readonly value: number }

export const numberEntry = (typed: string, current: number, least: number, most: number, places: number): NumberEntry => {
  const text = typed.trim()
  const parsed = Number(text.replace(",", "."))
  if (text === "" || !Number.isFinite(parsed)) return { ok: false, reason: "notNumber", typed: text, value: current }
  const scale = 10 ** places
  const rounded = Math.round(parsed * scale) / scale
  const kept = Math.min(most, Math.max(least, rounded))
  return kept === rounded ? { ok: true, value: kept } : { ok: false, reason: "outside", typed: text, value: kept }
}

export const weightEntry = (typed: string, current: number): NumberEntry => numberEntry(typed, current, WEIGHT_LEAST, WEIGHT_MOST, 2)
