export * as WebFetchPace from "./fetch-pace"


export const HOST_INTERVAL_MS = 4_000
export const HOST_BURST = 3
export const HOST_DAILY_LIMIT = 150
export const JITTER_FRACTION = 0.4
export const SAME_URL_LIMIT = 3

export interface HostState {
  readonly day: string
  readonly count: number
  readonly tokens: number
  readonly updatedAt: number
}

export type Decision =
  | { readonly kind: "go"; readonly waitMs: number; readonly state: HostState }
  | { readonly kind: "deny"; readonly reason: string }

export interface Limits {
  readonly intervalMs?: number
  readonly burst?: number
  readonly dailyLimit?: number
}

const positive = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined

export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10)

export const hostOf = (url: string): string => {
  const host = new URL(url).hostname.toLowerCase().replace(/\.$/, "")
  return host.startsWith("www.") ? host.slice(4) : host
}

export const initialState = (now: number, limits?: Limits): HostState => ({
  day: dayOf(now),
  count: 0,
  tokens: positive(limits?.burst) ?? HOST_BURST,
  updatedAt: now,
})

export const decide = (state: HostState | undefined, now: number, limits?: Limits): Decision => {
  const intervalMs = positive(limits?.intervalMs) ?? HOST_INTERVAL_MS
  const burst = positive(limits?.burst) ?? HOST_BURST
  const dailyLimit = positive(limits?.dailyLimit) ?? HOST_DAILY_LIMIT
  const today = dayOf(now)
  const current = state ?? initialState(now, limits)
  const rolled: HostState = current.day === today ? current : { day: today, count: 0, tokens: burst, updatedAt: now }

  if (rolled.count >= dailyLimit)
    return {
      kind: "deny",
      reason:
        `Daily read limit reached for this site (${rolled.count}/${dailyLimit} today). This cap keeps our ` +
        `traffic in the range of a person reading, so the operator's IP is never banned for a runaway agent. ` +
        `Use what you already fetched, cite a different source, or resume tomorrow.`,
    }

  const base = Math.max(now, rolled.updatedAt)
  const elapsed = base - rolled.updatedAt
  const tokens = Math.min(burst, rolled.tokens + elapsed / intervalMs)
  const shortfallMs = tokens >= 1 ? 0 : Math.ceil((1 - tokens) * intervalMs)
  const fireAt = base + shortfallMs
  return {
    kind: "go",
    waitMs: Math.max(0, fireAt - now),
    state: {
      day: today,
      count: rolled.count + 1,
      tokens: Math.max(0, (tokens >= 1 ? tokens : 1) - 1),
      updatedAt: fireAt,
    },
  }
}

export const jitter = (ms: number, random: () => number, fraction = JITTER_FRACTION): number => {
  if (ms <= 0) return 0
  const factor = 1 + (random() * 2 - 1) * fraction
  return Math.max(0, Math.round(ms * factor))
}

export const isLoop = (seenCount: number, limit = SAME_URL_LIMIT): boolean => seenCount >= limit

export const loopReason = (url: string, seenCount: number): string =>
  `Refusing to fetch ${url} again — it has already been fetched ${seenCount} times in this session, ` +
  `which is a fetch loop rather than research. The earlier result is already in the transcript; re-read ` +
  `that instead, or fetch a DIFFERENT source.`
