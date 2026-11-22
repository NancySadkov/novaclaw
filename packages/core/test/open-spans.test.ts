import { expect, test } from "bun:test"
import { Deferred, Effect, Fiber } from "effect"
import { OpenSpans } from "@novaclaw/core/util/open-spans"

test("🔴 a parked Effect.fn is named with its whole span path, and forgotten once it ends", async () => {
  const gate = Deferred.makeUnsafe<void>()
  const inner = Effect.fn("Probe.inner")(function* () {
    yield* Deferred.await(gate)
  })
  const outer = Effect.fn("Probe.outer")(function* () {
    yield* inner()
  })
  const fiber = Effect.runFork(outer().pipe(Effect.withTracer(OpenSpans.tracer)))
  await Bun.sleep(20)
  const parked = OpenSpans.snapshot().find((span) => span.name === "Probe.inner")
  expect(parked?.path).toBe("Probe.outer > Probe.inner")
  expect(OpenSpans.snapshot().some((span) => span.name === "Probe.outer")).toBe(false)
  Deferred.doneUnsafe(gate, Effect.void)
  await Effect.runPromise(Fiber.join(fiber))
  expect(OpenSpans.snapshot().some((span) => span.name.startsWith("Probe."))).toBe(false)
})
