export * as FiberReentry from "./fiber-reentry"

import { Effect } from "effect"
import { OpenSpans } from "@novaclaw/core/util/open-spans"

export const MAX_REPORTS = 20

export interface Reentry {
  readonly span?: string
  readonly path?: string
  readonly stack: string
}

interface ProbedFiber {
  __novaclawInLoop?: boolean
  readonly currentSpan?: { readonly name?: string; readonly spanId?: string }
}

export const install = (record: (reentry: Reentry) => void, limit = MAX_REPORTS): (() => void) => {
  const sample = Effect.runSync(Effect.withFiber((fiber) => Effect.succeed(fiber)))
  const proto = Object.getPrototypeOf(sample) as { runLoop?: (this: ProbedFiber, effect: unknown) => unknown }
  const original = proto.runLoop
  if (typeof original !== "function") return () => {}
  let reported = 0
  proto.runLoop = function (this: ProbedFiber, effect: unknown) {
    if (this.__novaclawInLoop === true && reported < limit) {
      reported++
      const span = this.currentSpan
      try {
        record({
          ...(span?.name === undefined ? {} : { span: span.name }),
          ...(span?.spanId === undefined ? {} : { path: OpenSpans.pathOf(span.spanId) }),
          stack: (new Error().stack ?? "").split("\n").slice(1, 30).map((line) => line.trim()).join(" | "),
        })
      } catch {}
    }
    const outer = this.__novaclawInLoop
    this.__novaclawInLoop = true
    try {
      return original.call(this, effect)
    } finally {
      this.__novaclawInLoop = outer
    }
  }
  return () => {
    proto.runLoop = original
  }
}
