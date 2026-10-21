
export interface EventPressureSample {
  readonly accepted: number
  readonly bufferedAtOverflow: number
  readonly windowMs: number
  readonly overflowed: boolean
  readonly generation: number
}

export type EventPressureVerdict =
  | { readonly kind: "healthy" }
  | { readonly kind: "brief-burst"; readonly ratePerSec: number }
  /** Sustained: the backlog is still growing. A reload makes this worse, so the verdict forbids one. */
  | { readonly kind: "sustained-flood"; readonly ratePerSec: number; readonly buffered: number }

export const FLOOD_RATE_PER_SEC = 40
export const FLOOD_SUSTAIN_MS = 8_000

export function classifyEventPressure(
  sample: EventPressureSample,
  policy?: { readonly ratePerSec?: number; readonly sustainMs?: number },
): EventPressureVerdict {
  const rateFloor = policy?.ratePerSec ?? FLOOD_RATE_PER_SEC
  const sustainMs = policy?.sustainMs ?? FLOOD_SUSTAIN_MS
  const rate = sample.windowMs > 0 ? (sample.accepted / sample.windowMs) * 1000 : 0
  if (rate < rateFloor) {
    return sample.overflowed ? { kind: "brief-burst", ratePerSec: rate } : { kind: "healthy" }
  }
  if (sample.windowMs >= sustainMs) {
    return { kind: "sustained-flood", ratePerSec: rate, buffered: sample.bufferedAtOverflow }
  }
  return { kind: "brief-burst", ratePerSec: rate }
}

export function createEventPressureProbe(input?: { readonly now?: () => number; readonly sustainMs?: number }) {
  const now = input?.now ?? Date.now
  let generation = 0
  let accepted = 0
  let bufferedAtOverflow = 0
  let overflowed = false
  let since = now()

  return {
    reconnected() {
      generation += 1
      accepted = 0
      overflowed = false
      since = now()
    },
    acceptedEvent() {
      accepted += 1
    },
    overflowed(buffered: number) {
      overflowed = true
      bufferedAtOverflow = buffered
    },
    verdict(): EventPressureVerdict {
      return classifyEventPressure(
        {
          accepted,
          bufferedAtOverflow,
          windowMs: now() - since,
          overflowed,
          generation,
        },
        input?.sustainMs === undefined ? undefined : { sustainMs: input.sustainMs },
      )
    },
    sample(): EventPressureSample {
      return { accepted, bufferedAtOverflow, windowMs: now() - since, overflowed, generation }
    },
    resetWindow() {
      accepted = 0
      since = now()
    },
  }
}

export type EventPressureProbe = ReturnType<typeof createEventPressureProbe>
