import { expect, test } from "bun:test"
import { Deferred, Effect, Exit, Fiber, Scope } from "effect"
import { ConnectionPermit } from "@novaclaw/core/database/connection-permit"
import { OpenSpans } from "@novaclaw/core/util/open-spans"

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect.pipe(Effect.withTracer(OpenSpans.tracer)))

test("🔴 a query cannot wait forever for a connection a transaction never gives back: it fails naming the holder", async () => {
  const reports: string[] = []
  const exit = await run(
    Effect.gen(function* () {
      const permit = yield* ConnectionPermit.make("conn", { reportAfterMs: 30, failAfterMs: 120, report: (line) => reports.push(line) })
      const scope = yield* Scope.make()
      yield* Scope.provide(permit.transactionAcquirer, scope).pipe(Effect.withSpan("Holder.parkedTransaction"))
      const waited = yield* permit.acquirer.pipe(Effect.withSpan("Waiter.read"), Effect.exit)
      yield* Scope.close(scope, Exit.void)
      return waited
    }),
  )
  expect(Exit.isFailure(exit)).toBe(true)
  expect(String(Exit.isFailure(exit) ? exit.cause : "")).toContain("Holder.parkedTransaction")
  expect(reports.some((line) => line.includes("Waiter.read") && line.includes("Holder.parkedTransaction"))).toBe(true)
})

test("an ordinary query waits for a short transaction and gets the connection", async () => {
  const result = await run(
    Effect.gen(function* () {
      const permit = yield* ConnectionPermit.make("conn", { reportAfterMs: 1_000, failAfterMs: 2_000, report: () => {} })
      const released = yield* Deferred.make<void>()
      const holder = yield* Effect.scoped(
        permit.transactionAcquirer.pipe(Effect.andThen(Deferred.await(released))),
      ).pipe(Effect.forkChild)
      const reader = yield* permit.acquirer.pipe(Effect.forkChild)
      yield* Effect.sleep("20 millis")
      yield* Deferred.succeed(released, undefined)
      yield* Fiber.join(holder)
      return yield* Fiber.join(reader)
    }),
  )
  expect(result).toBe("conn")
  expect(ConnectionPermit.current()).toEqual([])
})

test("an interrupted waiter leaves the permit free for the next caller", async () => {
  const result = await run(
    Effect.gen(function* () {
      const permit = yield* ConnectionPermit.make("conn", { reportAfterMs: 1_000, failAfterMs: 2_000, report: () => {} })
      const scope = yield* Scope.make()
      yield* Scope.provide(permit.transactionAcquirer, scope)
      const waiter = yield* permit.acquirer.pipe(Effect.forkChild)
      yield* Effect.sleep("10 millis")
      yield* Fiber.interrupt(waiter)
      yield* Scope.close(scope, Exit.void)
      return yield* permit.acquirer.pipe(Effect.timeout("200 millis"))
    }),
  )
  expect(result).toBe("conn")
})
