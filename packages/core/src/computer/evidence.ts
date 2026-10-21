export * as ComputerEvidence from "./evidence"

import { ComputerVerify } from "./verify"
import type { ComputerActions } from "./actions"



export type Capture =
  | { readonly ok: true; readonly digest: string }
  | { readonly ok: false; readonly reason: string }

export const captured = (digest: string): Capture => ({ ok: true, digest })
export const captureFailed = (reason: string): Capture => ({ ok: false, reason })

export interface Input {
  readonly kind: ComputerActions.Action["kind"]
  readonly watchIdlePair: readonly [Capture, Capture]
  readonly watchAfter: Capture
  readonly frameIdlePair: readonly [Capture, Capture]
  readonly frameAfter: Capture
  readonly watchSettled?: Capture
}


export type FrameContext =
  | { readonly known: true; readonly animated: boolean; readonly changed: boolean }
  | { readonly known: false; readonly reason: string }

export type Attributed = {
  readonly kind: "attributed"
  readonly late: boolean
  readonly verdict: ComputerVerify.Verdict
  readonly frame: FrameContext
}

export type NoVisibleEffect = {
  readonly kind: "no-visible-effect"
  readonly corroboratedByFrame: boolean
  readonly settled: boolean
  readonly advice: string
  readonly verdict: ComputerVerify.Verdict
  readonly frame: FrameContext
}

export type NeedsAdjudication = {
  readonly kind: "needs-adjudication"
  readonly reason: string
  readonly verdict: ComputerVerify.Verdict
  readonly frame: FrameContext
}

export type Inconclusive = {
  readonly kind: "inconclusive"
  readonly reason: string
  readonly verdict: ComputerVerify.Verdict
  readonly frame: FrameContext
}

export type CaptureFailed = {
  readonly kind: "capture-failed"
  readonly failed: ReadonlyArray<{ readonly capture: string; readonly reason: string }>
  readonly advice: string
}

export type Attribution = Attributed | NoVisibleEffect | NeedsAdjudication | Inconclusive | CaptureFailed

const CAPTURE_ADVICE =
  "A capture the verdict depends on did not happen, so the screen was never observed. This is NOT " +
  "evidence that the action did nothing: `scrot -o` overwrites one path, so a failed capture leaves " +
  "the PREVIOUS image in place and its digest would read as an unchanged screen. Re-capture before " +
  "concluding anything."

const ADJUDICATION_REASON =
  "The watch region animates on its own, so a difference inside it carries no attribution: the " +
  "digest cannot separate the action's effect from the animation. Ask the adjudicator whether the " +
  "prediction is visible in the after-frame."


const okDigest = (capture: Capture): string | undefined => (capture.ok ? capture.digest : undefined)

const frameContext = (pair: readonly [Capture, Capture], after: Capture): FrameContext => {
  const idleA = okDigest(pair[0])
  const idleB = okDigest(pair[1])
  const end = okDigest(after)
  if (idleA === undefined || idleB === undefined || end === undefined) {
    const missing = [
      idleA === undefined && "frameIdlePair[0]",
      idleB === undefined && "frameIdlePair[1]",
      end === undefined && "frameAfter",
    ].filter((v): v is string => typeof v === "string")
    return { known: false, reason: `not captured: ${missing.join(", ")}` }
  }
  return { known: true, animated: idleA !== idleB, changed: idleB !== end }
}

export function attribute(input: Input): Attribution {
  const failed: Array<{ capture: string; reason: string }> = []
  for (const [name, capture] of [
    ["watchIdlePair[0]", input.watchIdlePair[0]],
    ["watchIdlePair[1]", input.watchIdlePair[1]],
    ["watchAfter", input.watchAfter],
  ] as const) {
    if (!capture.ok) failed.push({ capture: name, reason: capture.reason })
  }
  if (failed.length > 0) return { kind: "capture-failed", failed, advice: CAPTURE_ADVICE }

  const idleFirst = okDigest(input.watchIdlePair[0])
  const before = okDigest(input.watchIdlePair[1])
  const after = okDigest(input.watchAfter)
  if (idleFirst === undefined || before === undefined || after === undefined)
    return { kind: "capture-failed", failed: [{ capture: "watch", reason: "not captured" }], advice: CAPTURE_ADVICE }

  const frame = frameContext(input.frameIdlePair, input.frameAfter)
  const verdict = ComputerVerify.judge(ComputerVerify.sampled({ kind: input.kind, idle: [idleFirst, before], after }))

  const expectation = ComputerVerify.expectationFor(input.kind)
  if (expectation === "may-change") {
    return {
      kind: "inconclusive",
      reason:
        "a pointer move is not attributable: hover states legitimately change pixels and legitimately " +
        "do not, so neither outcome carries information",
      verdict,
      frame,
    }
  }
  if (expectation === "must-not-change") {
    return {
      kind: "inconclusive",
      reason:
        verdict.kind === "changed-while-observing"
          ? "an observation, and the screen moved during it — every coordinate grounded from the earlier frame is stale"
          : "an observation changes nothing by design, so there is nothing to attribute",
      verdict,
      frame,
    }
  }

  const watchAnimated = idleFirst !== before

  if (!verdict.ok && verdict.kind === "no-visible-effect") {
    const settle = input.watchSettled
    const lateChange = settle !== undefined && settle.ok && settle.digest !== before
    if (lateChange && !watchAnimated) return { kind: "attributed", late: true, verdict, frame }
    if (lateChange) return { kind: "needs-adjudication", reason: ADJUDICATION_REASON, verdict, frame }
    return {
      kind: "no-visible-effect",
      corroboratedByFrame: frame.known && (frame.animated || frame.changed),
      settled: settle !== undefined && settle.ok,
      advice: verdict.advice,
      verdict,
      frame,
    }
  }

  if (verdict.ok && verdict.kind === "changed") return { kind: "attributed", late: false, verdict, frame }

  return { kind: "needs-adjudication", reason: ADJUDICATION_REASON, verdict, frame }
}

