
export const RECONNECT_BASE_MS = 250

export const RECONNECT_CAP_MS = 30_000

const JITTER_FLOOR = 0.5

export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const steps = Math.max(0, Math.floor(attempt))
  const ceiling = Math.min(RECONNECT_CAP_MS, RECONNECT_BASE_MS * 2 ** Math.min(steps, 40))
  const factor = JITTER_FLOOR + Math.min(1, Math.max(0, random())) * (1 - JITTER_FLOOR)
  return Math.round(ceiling * factor)
}

export const START_POLL_MS = 500

export function streamRetryDelayMs(
  input: { readonly attempt: number; readonly starting: boolean },
  random: () => number = Math.random,
): number {
  if (input.starting) return START_POLL_MS
  return reconnectDelayMs(input.attempt, random)
}

export const STREAM_HEARTBEAT_MS = 15_000

export const STREAM_START_HEARTBEAT_MS = 3_000

export function streamHeartbeatMs(starting: boolean): number {
  return starting ? STREAM_START_HEARTBEAT_MS : STREAM_HEARTBEAT_MS
}
