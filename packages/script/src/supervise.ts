
export const RESTART_BACKOFF_START_MS = 1_000
export const RESTART_BACKOFF_CAP_MS = 30_000
export const BACKOFF_RESET_ALIVE_MS = 60_000
export const FAST_CRASH_MS = 10_000
export const FAST_CRASH_GIVEUP = 5
export const LIVENESS_FAILURE_LIMIT = 3

export const HISTORY_RESET_ALIVE_MS = 60 * 60_000

export const SLOW_CRASH_GIVEUP = 3

export interface SuperviseState {
  readonly fastCrashes: number
  readonly slowCrashes: number
  readonly backoffMs: number
}

export const initialSuperviseState: SuperviseState = {
  fastCrashes: 0,
  slowCrashes: 0,
  backoffMs: RESTART_BACKOFF_START_MS,
}

export type SuperviseDecision =
  | { readonly action: "stop-clean" }
  | { readonly action: "giveup" }
  | { readonly action: "restart"; readonly delayMs: number; readonly next: SuperviseState }

export type LivenessDecision = {
  readonly action: "continue" | "restart"
  readonly failures: number
}

export type StopReason = "intentional" | "crash" | "unresponsive" | "start-failed"

export type SuperviseStatus =
  | { readonly phase: "starting" }
  | { readonly phase: "running" }
  /** A deliberate stop — quit, relaunch, update. Never a fault, never counted, never telemetry. */
  | { readonly phase: "stopped" }
  | {
      readonly phase: "restarting"
      readonly reason: Exclude<StopReason, "intentional">
      readonly attempt: number
      readonly nextAttemptInMs: number
    }
  | {
      readonly phase: "gave-up"
      readonly reason: Exclude<StopReason, "intentional">
      readonly attempts: number
    }

export function livenessDecision(failures: number, healthy: boolean): LivenessDecision {
  if (healthy) return { action: "continue", failures: 0 }
  const next = failures + 1
  return { action: next >= LIVENESS_FAILURE_LIMIT ? "restart" : "continue", failures: next }
}

export function superviseDecision(state: SuperviseState, exit: { code: number; aliveMs: number }): SuperviseDecision {
  if (exit.code === 0) return { action: "stop-clean" }
  const forgiven = exit.aliveMs >= HISTORY_RESET_ALIVE_MS
  const fastCrashes = forgiven || exit.aliveMs >= FAST_CRASH_MS ? 0 : state.fastCrashes + 1
  const slowCrashes = forgiven || exit.aliveMs < FAST_CRASH_MS ? 0 : state.slowCrashes + 1
  if (fastCrashes >= FAST_CRASH_GIVEUP) return { action: "giveup" }
  if (slowCrashes >= SLOW_CRASH_GIVEUP) return { action: "giveup" }
  const backoffMs = exit.aliveMs >= BACKOFF_RESET_ALIVE_MS ? RESTART_BACKOFF_START_MS : state.backoffMs
  return {
    action: "restart",
    delayMs: backoffMs,
    next: { fastCrashes, slowCrashes, backoffMs: Math.min(backoffMs * 2, RESTART_BACKOFF_CAP_MS) },
  }
}
