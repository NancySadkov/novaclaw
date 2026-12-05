const UNITS: Readonly<Record<string, number>> = { "": 1, k: 1024, m: 1024 * 1024 }

export const parseTokenCount = (raw: string): number | undefined => {
  const typed = raw.trim().toLowerCase().replace(/[\s,_]/g, "")
  const match = /^(\d+(?:\.\d+)?)([km]?)$/.exec(typed)
  if (match === null) return undefined
  const value = Number(match[1]) * UNITS[match[2]!]!
  return Number.isFinite(value) ? Math.round(value) : undefined
}

export const formatTokenCount = (value: number): string => {
  if (value >= 1024 * 1024 && value % (1024 * 1024) === 0) return `${value / (1024 * 1024)}M`
  if (value >= 1024 && value % 1024 === 0) return `${value / 1024}K`
  return String(value)
}
