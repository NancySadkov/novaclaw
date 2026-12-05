export * as WorkerFailureStreak from "./failure-streak"

export const REPEATS_TO_NAME = 3

export interface Streak {
  readonly note: (cause: string, stored: number) => number
  readonly repeating: () => string | undefined
}

export const make = (): Streak => {
  let count = 0
  let same = 0
  let last: string | undefined
  return {
    note: (cause, stored) => {
      count++
      same = cause === last ? same + 1 : 1
      last = cause
      return Math.max(stored, count)
    },
    repeating: () => (same >= REPEATS_TO_NAME ? last : undefined),
  }
}

const spoken = (ms: number) =>
  ms < 90_000 ? `${Math.round(ms / 1_000)} s` : `${Math.round(ms / 60_000)} min`

export const repeatingMessage = (cause: string, delayMs: number): string =>
  `The session worker keeps stopping the same way (${cause.replace(/^worker-failure:\s*/, "").slice(0, 160)}). ` +
  `Trying again in ${spoken(delayMs)}; each try waits longer. Stop the colleague to end the retries.`
