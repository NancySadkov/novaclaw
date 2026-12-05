export const MIN_STRENGTH = 1e-4
export const ZERO_ZONE = 0.02
const DECADES = -Math.log10(MIN_STRENGTH)

export const strengthAt = (position: number): number => {
  const p = Math.max(0, Math.min(1, position))
  if (p < ZERO_ZONE) return 0
  return 10 ** (-DECADES * (1 - (p - ZERO_ZONE) / (1 - ZERO_ZONE)))
}

export const strengthPosition = (strength: number): number => {
  if (!(strength > 0)) return 0
  const decades = Math.max(0, Math.min(DECADES, -Math.log10(Math.min(1, strength))))
  return ZERO_ZONE + (1 - ZERO_ZONE) * (1 - decades / DECADES)
}

export const strengthText = (strength: number): string => {
  if (!(strength > 0)) return "0"
  if (strength >= 0.995) return "1"
  if (strength >= 0.01) return strength.toFixed(2)
  return strength.toPrecision(2)
}

export const intervalText = (interval: number | null | undefined): string => {
  if (interval === null || interval === undefined || !Number.isFinite(interval)) return "∞"
  const tokens = Math.round(interval)
  if (tokens < 10_000) return String(tokens)
  if (tokens < 1_000_000) return `${Math.round(tokens / 1_000)}k`
  return `${(tokens / 1_000_000).toFixed(1)}M`
}

export const MIN_HALF_LIFE = 1
export const MAX_HALF_LIFE = 100 * 365.25 * 24 * 3_600
export const NEVER_ZONE = 0.98
const SPAN = Math.log(MAX_HALF_LIFE / MIN_HALF_LIFE)

export const halfLifeAt = (position: number): number => {
  const p = Math.max(0, Math.min(1, position))
  if (p > NEVER_ZONE) return Number.POSITIVE_INFINITY
  return MIN_HALF_LIFE * Math.exp((SPAN * p) / NEVER_ZONE)
}

export const halfLifePosition = (seconds: number | null | undefined): number => {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return 1
  const clamped = Math.max(MIN_HALF_LIFE, Math.min(MAX_HALF_LIFE, seconds))
  return (NEVER_ZONE * Math.log(clamped / MIN_HALF_LIFE)) / SPAN
}

const UNITS: readonly [string, number][] = [
  ["y", 365.25 * 24 * 3_600],
  ["d", 24 * 3_600],
  ["h", 3_600],
  ["min", 60],
  ["s", 1],
]

export const halfLifeText = (seconds: number | null | undefined): string => {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "never"
  const total = Math.max(0, Math.round(seconds))
  const index = UNITS.findIndex(([, size]) => total >= size)
  if (index < 0) return "0 s"
  const [unit, size] = UNITS[index]!
  const count = Math.floor(total / size)
  const next = UNITS[index + 1]
  const rest = next === undefined ? 0 : Math.floor((total - count * size) / next[1])
  return rest > 0 ? `${count} ${unit} ${rest} ${next![0]}` : `${count} ${unit}`
}
