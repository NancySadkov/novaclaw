
export const fromMs = (ms: number | undefined, unitMs: number): string => {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return ""
  const value = ms / unitMs
  return String(Number.parseFloat(value.toFixed(3)))
}

export const toMs = (text: string, unitMs: number): number | undefined => {
  const value = Number.parseFloat(text)
  if (!Number.isFinite(value) || value <= 0) return undefined
  return Math.round(value * unitMs)
}

export const MINUTE_MS = 60_000
export const SECOND_MS = 1_000
