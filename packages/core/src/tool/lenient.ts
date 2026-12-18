export * as Lenient from "./lenient"

export const clampInt = (value: number | undefined, minimum: number, maximum: number, fallback: number): number =>
  value === undefined || !Number.isFinite(value) ? fallback : Math.min(maximum, Math.max(minimum, Math.round(value)))

export const clamp = (value: number | undefined, minimum: number, maximum: number): number | undefined =>
  value === undefined || !Number.isFinite(value) ? undefined : Math.min(maximum, Math.max(minimum, value))
