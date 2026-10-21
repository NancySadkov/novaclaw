export * as MessengerPace from "./pace"

import { Context, Duration, Effect, Layer, Schema, Semaphore } from "effect"
import { makeGlobalNode } from "../effect/app-node"


export const CHARS_PER_SECOND = 15
export const MIN_DELAY_MS = 700
export const MAX_DELAY_MS = 6_000
export const INTER_MESSAGE_GAP_MS = 500
export const SEND_DEADLINE_MS = 30_000

export class TimeoutError extends Schema.TaggedErrorClass<TimeoutError>()("MessengerPace.TimeoutError", {
  reason: Schema.String,
}) {}

export interface PaceOptions {
  readonly charsPerSecond?: number
  readonly minMs?: number
  readonly maxMs?: number
}

export const PACE_CPS_DEFAULT = CHARS_PER_SECOND
export const PACE_CPS_MIN = 3
export const PACE_CPS_MAX = 80
export const PACE_CPS_RISKY = 30
export const PACE_SETTING_KEY = "paceCharsPerSecond"

export const paceFromSettings = (settings: Record<string, string>): PaceOptions | undefined => {
  const raw = Number((settings[PACE_SETTING_KEY] ?? "").trim())
  if (!Number.isFinite(raw) || raw <= 0) return undefined
  return { charsPerSecond: Math.min(PACE_CPS_MAX, Math.max(PACE_CPS_MIN, raw)) }
}

export const typingDelayMs = (text: string, options?: PaceOptions): number => {
  const cps = options?.charsPerSecond ?? CHARS_PER_SECOND
  const min = options?.minMs ?? MIN_DELAY_MS
  const max = options?.maxMs ?? MAX_DELAY_MS
  const typed = (text.length / cps) * 1000
  return Math.round(Math.min(max, Math.max(min, typed)))
}

export interface Pacer {
  readonly paced: <A, E, R>(
    text: string,
    send: Effect.Effect<A, E, R>,
    perCall?: PaceOptions,
  ) => Effect.Effect<A, E | TimeoutError, R>
}

export const make = (options?: PaceOptions & { readonly sleep?: (ms: number) => Effect.Effect<void> }): Pacer => {
  const gate = Semaphore.makeUnsafe(1)
  const sleep = options?.sleep ?? ((ms: number) => Effect.sleep(Duration.millis(ms)))
  const gap = options?.sleep !== undefined ? 0 : INTER_MESSAGE_GAP_MS
  return {
    paced: (text, send, perCall) =>
      gate.withPermit(
        Effect.gen(function* () {
          yield* sleep(typingDelayMs(text, { ...options, ...perCall }))
          const result = yield* send.pipe(
            Effect.timeoutOrElse({
              duration: Duration.millis(SEND_DEADLINE_MS),
              orElse: () =>
                Effect.fail(
                  new TimeoutError({
                    reason: `The messenger provider did not answer within ${SEND_DEADLINE_MS / 1000} seconds; delivery is uncertain, so NovaClaw did not retry it.`,
                  }),
                ),
            }),
          )
          yield* sleep(gap)
          return result
        }),
      ),
  }
}

export class Service extends Context.Service<Service, Pacer>()("@novaclaw/v2/MessengerPace") {}

export const layer = Layer.sync(Service, () => make())

export const layerWith = (options: PaceOptions & { readonly sleep?: (ms: number) => Effect.Effect<void> }) =>
  Layer.sync(Service, () => make(options))

export const node = makeGlobalNode({ service: Service, layer, deps: [] })
