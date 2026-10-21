export * as RecoveryCadence from "./recovery-cadence"

import { Effect } from "effect"
import { ProviderRecovery } from "./provider-recovery"

export interface DueRoute {
  readonly providerID: string
  readonly id: string
  readonly failures: number
  readonly next: number
}

export const dueRoutes = (state: ProviderRecovery.State, at: number): readonly DueRoute[] => {
  const due: DueRoute[] = []
  for (const [key, entry] of Object.entries(state)) {
    if (entry.next > at || entry.refusal === true) continue
    const slash = key.indexOf("/")
    if (slash <= 0 || slash === key.length - 1) continue
    const ref = { providerID: key.slice(0, slash), id: key.slice(slash + 1) }
    if (entry.recoveredAt !== undefined && ProviderRecovery.substitutedHold(state, ref, at)) continue
    due.push({ ...ref, failures: entry.failures, next: entry.next })
  }
  return due
}

export type ProbeOutcome =
  | { readonly kind: "ok" }
  | {
      readonly kind: "failed"
      readonly reason?: string
      readonly rateLimited?: boolean
    }
  /**
   * The model is in no catalog, so there is nothing to probe and nothing to recover. The row is
   * DROPPED — not failed, not deferred: a stored reference to an entity that does not exist is the
   * ghost the sweep removes, and a prober that keeps re-stating it is how the ledger filled with rows
   * at 78/36/8 failures that nothing would ever resolve.
   */
  | { readonly kind: "gone" }
  | { readonly kind: "deferred"; readonly until: number }

export const endpointDeferral = (
  lastProbedAt: number | undefined,
  now: number,
  minIntervalMs: number,
): number | undefined =>
  lastProbedAt !== undefined && now - lastProbedAt < minIntervalMs ? lastProbedAt + minIntervalMs : undefined

export const settled = (
  state: ProviderRecovery.State,
  route: { readonly providerID: string; readonly id: string },
  outcome: ProbeOutcome,
  at: number,
  jitter: number,
): ProviderRecovery.State => {
  const ref = { providerID: route.providerID, id: route.id }
  if (outcome.kind === "ok") return ProviderRecovery.probeAnswered(state, ref, at)
  if (outcome.kind === "gone") return ProviderRecovery.forgotten(state, ref)
  if (outcome.kind === "deferred") return ProviderRecovery.deferred(state, ref, outcome.until)
  return ProviderRecovery.exhausted(state, ref, at, "outage", outcome.reason, {
    ...(outcome.rateLimited ? { minDelayMs: ProviderRecovery.RATE_LIMIT_MIN_DELAY_MS } : {}),
    jitter,
  })
}

export interface CadenceDeps {
  readonly read: () => Effect.Effect<ProviderRecovery.State>
  readonly probe: (route: DueRoute) => Effect.Effect<ProbeOutcome>
  readonly apply: (route: DueRoute, outcome: ProbeOutcome, at: number) => Effect.Effect<void>
  readonly now: () => number
  readonly tickMs: number
}

export const runCadence = (deps: CadenceDeps): Effect.Effect<never> =>
  Effect.gen(function* () {
    for (;;) {
      const due = dueRoutes(yield* deps.read(), deps.now())
      for (const route of due) {
        const outcome = yield* deps
          .probe(route)
          .pipe(Effect.catchCause(() => Effect.succeed({ kind: "failed" as const, reason: "probe failed" })))
        yield* deps.apply(route, outcome, deps.now())
      }
      yield* Effect.sleep(deps.tickMs)
    }
  }).pipe(Effect.orDie)
