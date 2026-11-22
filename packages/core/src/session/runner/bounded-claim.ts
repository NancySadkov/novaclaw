export * as BoundedClaim from "./bounded-claim"

import { Duration, Effect } from "effect"
import { Log } from "@novaclaw/schema/log"
import { OpenSpans } from "../../util/open-spans"

export const CLAIM_BOUND_MS = 45_000

export const bounded = <A>(
  claim: Effect.Effect<readonly A[]>,
  input: { readonly sessionID: string; readonly event: string; readonly boundMs?: number },
): Effect.Effect<readonly A[]> => {
  const boundMs = input.boundMs ?? CLAIM_BOUND_MS
  return claim.pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(boundMs),
      orElse: () =>
        Log.event("session.nudge.claim.abandoned", {
          "session.id": input.sessionID,
          "nudge.event": input.event,
          "nudge.bound.ms": boundMs,
          "nudge.open.spans": OpenSpans.snapshot()
            .slice(0, 6)
            .map((span) => `${span.ageMs}ms ${span.path}`)
            .join(" | "),
        }).pipe(Effect.as([] as readonly A[])),
    }),
  )
}
