import { expect, test } from "bun:test"
import { Effect } from "effect"
import { FiberReentry } from "./fiber-reentry"

test("🔴 a fiber whose run loop is entered again while it is running is recorded with the caller's stack", async () => {
  const reports: FiberReentry.Reentry[] = []
  const remove = FiberReentry.install((reentry) => reports.push(reentry))
  try {
    await Effect.runPromise(
      Effect.withFiber((fiber) => {
        ;(fiber as unknown as { evaluate: (effect: unknown) => void }).evaluate(Effect.void)
        return Effect.void
      }).pipe(Effect.withSpan("Probe.reentered")),
    )
  } finally {
    remove()
  }
  expect(reports.length).toBeGreaterThan(0)
  expect(reports[0]!.stack.length).toBeGreaterThan(0)
})

test("ordinary Effect programs never trip the probe", async () => {
  const reports: FiberReentry.Reentry[] = []
  const remove = FiberReentry.install((reentry) => reports.push(reentry))
  try {
    const value = await Effect.runPromise(
      Effect.gen(function* () {
        let total = 0
        for (let index = 0; index < 5_000; index++) {
          total += yield* Effect.succeed(index)
          if (index % 500 === 0) yield* Effect.sleep("1 millis")
        }
        const forked = yield* Effect.forkChild(Effect.succeed(1))
        yield* Effect.yieldNow
        return total + (yield* Effect.raceFirst(Effect.succeed(1), Effect.never)) + 0 * Number(forked.id)
      }),
    )
    expect(value).toBeGreaterThan(0)
  } finally {
    remove()
  }
  expect(reports).toEqual([])
})
