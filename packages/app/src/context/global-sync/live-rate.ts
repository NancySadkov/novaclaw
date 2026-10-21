
import { Token } from "@novaclaw/core/util/token"
import * as Timestamp from "@novaclaw/schema/time"

const WINDOW_MS = 10_000
const SAMPLE_BUCKET_MS = 250

export interface LiveRateState {
  chars: number
  compactionChars: number
  samples: Array<{ at: number; chars: number }>
}

export const createState = (): LiveRateState => ({ chars: 0, compactionChars: 0, samples: [] })

export function note(
  state: LiveRateState,
  chars: number,
  now: number,
  source: "generation" | "compaction" = "generation",
  at: number = now,
): void {
  if (chars <= 0) return
  state.chars += chars
  if (source === "compaction") state.compactionChars += chars
  const last = state.samples[state.samples.length - 1]
  const when = last && at < last.at ? last.at : at
  if (last && when - last.at < SAMPLE_BUCKET_MS) last.chars += chars
  else state.samples.push({ at: when, chars })
  while (state.samples.length > 0 && when - state.samples[0]!.at > WINDOW_MS) state.samples.shift()
}

export interface LiveRateSnapshot {
  readonly approxTokens: number
  readonly approxCompactionTokens: number
  readonly tps: number
}

export function generatedDelta(event: {
  readonly type: string
  readonly properties?: unknown
}):
  | {
      readonly sessionID: string
      readonly chars: number
      readonly source: "generation" | "compaction"
      readonly at?: number
    }
  | undefined {
  const properties = event.properties
  if (properties === null || typeof properties !== "object") return undefined
  const sessionID = "sessionID" in properties ? properties.sessionID : undefined
  if (typeof sessionID !== "string") return undefined
  const at = "timestamp" in properties ? Timestamp.toEpochMillis(properties.timestamp) : undefined
  const stamp = at === undefined ? {} : { at }

  if (
    event.type === "session.next.text.delta" ||
    event.type === "session.next.reasoning.delta" ||
    event.type === "session.next.tool.input.delta"
  ) {
    const delta = "delta" in properties ? properties.delta : undefined
    return typeof delta === "string" && delta.length > 0
      ? { sessionID, chars: delta.length, source: "generation", ...stamp }
      : undefined
  }
  if (event.type === "session.next.compaction.delta") {
    const text = "text" in properties ? properties.text : undefined
    return typeof text === "string" && text.length > 0
      ? { sessionID, chars: text.length, source: "compaction", ...stamp }
      : undefined
  }
  return undefined
}

export function snapshot(state: LiveRateState, now: number): LiveRateSnapshot {
  const inWindow = state.samples.filter((sample) => now - sample.at <= WINDOW_MS)
  const windowChars = inWindow.reduce((total, sample) => total + sample.chars, 0)
  const spanMs = inWindow.length > 0 ? Math.max(1000, now - inWindow[0]!.at) : 1000
  return {
    approxTokens: Token.estimateFromChars(state.chars),
    approxCompactionTokens: Token.estimateFromChars(state.compactionChars),
    tps: Token.estimateFromChars(windowChars) / (spanMs / 1000),
  }
}
