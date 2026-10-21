import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { runBounded } from "./fixture/bounded"


describe("runBounded", () => {
  test("an ordinary effect passes its value through untouched", async () => {
    expect(await runBounded(Effect.succeed(42), { ms: 1_000, label: "plain value" })).toBe(42)
  })

  test("a failure surfaces as a rejection, not as a timeout", async () => {
    const boom = Effect.fail(new Error("the drain refused"))
    await expect(runBounded(boom, { ms: 1_000, label: "should not be reported" })).rejects.toThrow()
  })

  test("🔴 a cooperative spin FAILS BY NAME instead of hanging", async () => {
    const spin = Effect.gen(function* () {
      for (;;) yield* Effect.yieldNow
    })
    const started = Date.now()
    await expect(runBounded(spin, { ms: 300, label: "steer loop never settled" })).rejects.toThrow(
      /steer loop never settled/,
    )
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  test("🔴 the bound still fires UNDER TestContext — the case that hangs an Effect-time bound", async () => {
    const spin = Effect.gen(function* () {
      for (;;) yield* Effect.yieldNow
    }).pipe(Effect.provide(Layer.mergeAll(TestClock.layer())))
    await expect(runBounded(spin, { ms: 300, label: "spin under a virtual clock" })).rejects.toThrow(
      /spin under a virtual clock/,
    )
  })

  test("🔴 an UNINTERRUPTIBLE runaway still fails by name — the bound must not block in its own cleanup", async () => {
    const spin = Effect.uninterruptible(
      Effect.gen(function* () {
        for (;;) yield* Effect.yieldNow
      }),
    )
    const started = Date.now()
    await expect(runBounded(spin, { ms: 200, label: "uninterruptible acquire never settled" })).rejects.toThrow(
      /uninterruptible acquire never settled/,
    )
    expect(Date.now() - started, "runBounded blocked waiting for an interrupt that cannot land").toBeLessThan(3_000)
  })

  test("the runaway is interrupted, not merely abandoned", async () => {
    let ticks = 0
    const spin = Effect.gen(function* () {
      for (;;) {
        ticks += 1
        yield* Effect.yieldNow
      }
    })
    await expect(runBounded(spin, { ms: 200, label: "counting spin" })).rejects.toThrow()
    const atFailure = ticks
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(ticks, "the fiber kept running after its bound fired").toBe(atFailure)
  })
})
