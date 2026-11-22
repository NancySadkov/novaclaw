export * as ComputerVerify from "./verify"

import type { ComputerActions } from "./actions"


export type Expectation =
  | "must-not-change"
  /** A pointer move: hover states legitimately change pixels, and legitimately do not. */
  | "may-change"
  /** An input action. Something should visibly happen — see the note above for why this matters. */
  | "should-change"

export const expectationFor = (kind: ComputerActions.Action["kind"]): Expectation => {
  switch (kind) {
    case "screenshot":
    case "cursor":
    case "copy_text":
    case "elements":
    case "assist":
    case "unassist":
      return "must-not-change"
    case "move":
      return "may-change"
    case "click":
    case "double_click":
    case "type":
    case "type_submit":
    case "key":
    case "scroll":
      return "should-change"
  }
}

export interface Observation {
  readonly kind: ComputerActions.Action["kind"]
  readonly before: string
  readonly after: string
  readonly animated?: boolean
}

export const sampled = (input: {
  readonly kind: ComputerActions.Action["kind"]
  readonly idle: readonly [string, string]
  readonly after: string
}): Observation => ({
  kind: input.kind,
  before: input.idle[1],
  after: input.after,
  animated: input.idle[0] !== input.idle[1],
})

export type Verdict =
  | { readonly ok: true; readonly kind: "changed" }
  /** Nothing changed and nothing should have — an observation behaved. */
  | { readonly ok: true; readonly kind: "stable" }
  /** A move: either outcome is legitimate, so there is nothing to conclude. */
  | { readonly ok: true; readonly kind: "inconclusive" }
  /**
   * The action ran cleanly and the screen is byte-identical. **The autolock signature.** Not proof of
   * failure — see `should-change` — but the single most informative thing the loop can know.
   */
  | { readonly ok: false; readonly kind: "no-visible-effect"; readonly advice: string }
  /**
   * The screen moved during an OBSERVATION. Something other than us is driving it: an animation, a
   * video, a second agent, a timer. Worth saying, because it makes every subsequent grounding stale.
   */
  | { readonly ok: false; readonly kind: "changed-while-observing"; readonly advice: string }

const NO_EFFECT_ADVICE =
  "The command ran and the screen did not change. Before retrying the same point, check that the " +
  "target application is not capturing the pointer (DOSBox's `autolock` does this: the host pointer " +
  "moves correctly while the application's own cursor does not follow), that the right window has " +
  "focus, and that nothing is overlaying the target. Re-screenshot and re-ground rather than " +
  "repeating the click."

const OBSERVING_ADVICE =
  "The screen changed while only observing, so something other than this agent is driving it — an " +
  "animation, a video, a timer, or another session. Any coordinate grounded from the earlier frame " +
  "is already stale; ground again from the newest capture."

export const judge = (observation: Observation): Verdict => {
  const changed = observation.before !== observation.after
  switch (expectationFor(observation.kind)) {
    case "must-not-change":
      if (changed)
        return observation.animated
          ? { ok: true, kind: "inconclusive" }
          : { ok: false, kind: "changed-while-observing", advice: OBSERVING_ADVICE }
      return { ok: true, kind: "stable" }
    case "may-change":
      return { ok: true, kind: "inconclusive" }
    case "should-change": {
      if (changed) return observation.animated ? { ok: true, kind: "inconclusive" } : { ok: true, kind: "changed" }
      return { ok: false, kind: "no-visible-effect", advice: NO_EFFECT_ADVICE }
    }
  }
}
