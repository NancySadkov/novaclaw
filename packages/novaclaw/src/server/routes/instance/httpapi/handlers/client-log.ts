export * as ClientLog from "./client-log"

import { RESERVED_ATTRIBUTES } from "@novaclaw/schema/log-events"


export const EXTRA_PREFIX = "client.extra."
export const DROPPED_ATTRIBUTE = "client.dropped"

export const SAFE_KEY = /^[A-Za-z][A-Za-z0-9._-]*$/
export const SAFE_SERVICE = /[^A-Za-z0-9._-]+/g

export const MAX_SERVICE_CHARS = 64
export const MAX_MESSAGE_CHARS = 4000
export const MAX_EXTRA_KEYS = 16
export const MAX_EXTRA_VALUE_CHARS = 512

export const BURST = 240
export const PER_SECOND = 5

export const truncate = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value)

export function service(input: string): string {
  const slug = truncate(input.trim().replace(SAFE_SERVICE, "-").replace(/^-+|-+$/g, ""), MAX_SERVICE_CHARS)
  return slug.length === 0 ? "unknown" : slug
}

export interface Extra {
  readonly annotations: Record<string, string>
  readonly dropped: number
}

export function extra(input: Readonly<Record<string, unknown>> | undefined): Extra {
  if (input === undefined) return { annotations: {}, dropped: 0 }
  const annotations: Record<string, string> = {}
  let dropped = 0
  for (const [key, value] of Object.entries(input)) {
    if (Object.keys(annotations).length >= MAX_EXTRA_KEYS || !SAFE_KEY.test(key)) {
      dropped += 1
      continue
    }
    annotations[`${EXTRA_PREFIX}${key}`] = truncate(render(value), MAX_EXTRA_VALUE_CHARS)
  }
  return { annotations, dropped }
}

function render(value: unknown): string {
  if (typeof value === "string") return value
  if (value === null || value === undefined) return String(value)
  if (typeof value === "object") {
    try {
      return JSON.stringify(value)
    } catch {
      return "[unserializable]"
    }
  }
  return String(value)
}

export class Limiter {
  private tokens: number
  private last: number
  private suppressed = 0

  constructor(
    private readonly burst: number = BURST,
    private readonly perSecond: number = PER_SECOND,
    now: number = Date.now(),
  ) {
    this.tokens = burst
    this.last = now
  }

  admit(now: number = Date.now()): number | undefined {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.perSecond)
    this.last = now
    if (this.tokens < 1) {
      this.suppressed += 1
      return undefined
    }
    this.tokens -= 1
    const carried = this.suppressed
    this.suppressed = 0
    return carried
  }
}

export const limiter = new Limiter()

export const reserved = (): ReadonlyArray<string> => RESERVED_ATTRIBUTES
