export * as CommunityAdmission from "./admission"


export const PER_SOURCE_PER_MINUTE = 120

export const GLOBAL_PER_MINUTE = 600

export const MAX_CONCURRENT = 8

const WINDOW_MS = 60_000

interface Bucket {
  count: number
  since: number
}

const MAX_SOURCES = 4_096

export interface State {
  readonly sources: Map<string, Bucket>
  global: Bucket
  inFlight: number
}

export const make = (): State => ({ sources: new Map(), global: { count: 0, since: 0 }, inFlight: 0 })

const tick = (bucket: Bucket, now: number, limit: number): boolean => {
  if (now - bucket.since >= WINDOW_MS) {
    bucket.since = now
    bucket.count = 0
  }
  bucket.count += 1
  return bucket.count <= limit
}

export type Refusal = "rate" | "busy"

export const admit = (state: State, source: string, now: number): Refusal | undefined => {
  if (state.inFlight >= MAX_CONCURRENT) return "busy"
  let bucket = state.sources.get(source)
  if (bucket === undefined) {
    if (state.sources.size >= MAX_SOURCES) {
      const oldest = state.sources.keys().next()
      if (!oldest.done) state.sources.delete(oldest.value)
    }
    bucket = { count: 0, since: now }
    state.sources.set(source, bucket)
  }
  if (!tick(bucket, now, PER_SOURCE_PER_MINUTE)) return "rate"
  if (!tick(state.global, now, GLOBAL_PER_MINUTE)) return "rate"
  state.inFlight += 1
  return undefined
}

export const release = (state: State): void => {
  state.inFlight = Math.max(0, state.inFlight - 1)
}

let live: State | undefined

export const current = (): State => (live ??= make())

export const reset = (): void => {
  live = undefined
}
