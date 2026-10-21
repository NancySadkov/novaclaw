import { describe, expect, test } from "bun:test"
import { Effect } from "effect"

import { sweepStaleOnce } from "@novaclaw/core/session/boot-recovery"

describe("the stale-lease cutoff", () => {
  test("🔴 advances between passes — it is read when the sweep RUNS, not when it is built", async () => {
    const cutoffs: number[] = []
    const attempts = {
      recoverStale: (cutoff: number) =>
        Effect.sync(() => {
          cutoffs.push(cutoff)
          return [] as never[]
        }),
    }

    const sweep = sweepStaleOnce(attempts as never)
    await Effect.runPromise(sweep)
    await new Promise((resolve) => setTimeout(resolve, 25))
    await Effect.runPromise(sweep)

    expect(cutoffs).toHaveLength(2)
    expect(cutoffs[1]!).toBeGreaterThan(cutoffs[0]!)
  })

  test("the cutoff trails now by the stale window, not by zero", () => {
    const cutoffs: number[] = []
    const attempts = {
      recoverStale: (cutoff: number) =>
        Effect.sync(() => {
          cutoffs.push(cutoff)
          return [] as never[]
        }),
    }
    const before = Date.now()
    Effect.runSync(sweepStaleOnce(attempts as never))
    expect(cutoffs[0]!).toBeLessThan(before)
  })
})
