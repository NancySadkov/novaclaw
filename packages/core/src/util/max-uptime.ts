export * as MaxUptime from "./max-uptime"

export const DEFAULT_MAX_UPTIME_MS = 24 * 60 * 60 * 1_000

const UNITS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 60 * 60_000,
  d: 24 * 60 * 60_000,
}

export function parseMaxUptime(value: string | number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_UPTIME_MS
  const text = String(value).trim().toLowerCase()
  if (text === "" || text === "off" || text === "0") return 0
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)?$/.exec(text)
  if (!match) throw new Error(`--max-uptime must look like 24h, 90m, 30s, 7d or 1500ms (got "${value}")`)
  const amount = Number(match[1])
  const unit = UNITS[match[2] ?? "ms"]!
  const ms = Math.round(amount * unit)
  if (!Number.isFinite(ms) || ms < 0) throw new Error(`--max-uptime must be a positive duration (got "${value}")`)
  return ms
}

export function shouldRotate(input: {
  readonly startedAt: number
  readonly now: number
  readonly maxUptimeMs: number
}): boolean {
  if (input.maxUptimeMs <= 0) return false
  return input.now - input.startedAt >= input.maxUptimeMs
}
