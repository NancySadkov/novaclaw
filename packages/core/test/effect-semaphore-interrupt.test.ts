import { describe, expect, test } from "bun:test"
import { Deferred, Effect, Exit, Fiber, Option } from "effect"
import * as Scheduler from "effect/Scheduler"
import * as Semaphore from "effect/Semaphore"

const YIELD_EVERY_STEP = 3
const STEPS_SWEPT = 40

interface Outcome {
  readonly yieldsBeforeInterrupt: number
  readonly interrupted: boolean
  readonly permitFree: boolean
}

const permitIsFree = (semaphore: Semaphore.Semaphore) =>
  semaphore.withPermitsIfAvailable(1)(Effect.void).pipe(Effect.map(Option.isSome))

const interruptHolderAfter = (
  yieldsBeforeInterrupt: number,
  setup: (semaphore: Semaphore.Semaphore) => Effect.Effect<Effect.Effect<void>>,
) =>
  Effect.gen(function* () {
    const semaphore = yield* Semaphore.make(1)
    const beforeYields = yield* setup(semaphore)
    const holder = yield* semaphore
      .withPermits(1)(Effect.void)
      .pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, YIELD_EVERY_STEP), Effect.forkChild)
    yield* beforeYields
    for (let step = 0; step < yieldsBeforeInterrupt; step++) yield* Effect.yieldNow
    yield* Fiber.interrupt(holder)
    const exit = yield* Fiber.await(holder)
    return {
      yieldsBeforeInterrupt,
      interrupted: Exit.isFailure(exit),
      permitFree: yield* permitIsFree(semaphore),
    } satisfies Outcome
  })

const sweep = async (setup: (semaphore: Semaphore.Semaphore) => Effect.Effect<Effect.Effect<void>>) => {
  const outcomes: Outcome[] = []
  for (let yieldsBeforeInterrupt = 0; yieldsBeforeInterrupt < STEPS_SWEPT; yieldsBeforeInterrupt++)
    outcomes.push(await Effect.runPromise(interruptHolderAfter(yieldsBeforeInterrupt, setup)))
  return outcomes
}

const expectNoLeakAcrossTheCommitPoint = (outcomes: readonly Outcome[]) => {
  expect(outcomes.some((outcome) => outcome.interrupted)).toBe(true)
  expect(outcomes.some((outcome) => !outcome.interrupted)).toBe(true)
  expect(outcomes.filter((outcome) => !outcome.permitFree).map((outcome) => outcome.yieldsBeforeInterrupt)).toEqual([])
}

describe("Semaphore.withPermits under interruption", () => {
  test("a permit taken while free is never left held by an interrupted holder, at any step", async () => {
    expectNoLeakAcrossTheCommitPoint(await sweep(() => Effect.succeed(Effect.void)))
  })

  test("a permit handed to a woken waiter is never left held when the waiter is interrupted, at any step", async () => {
    expectNoLeakAcrossTheCommitPoint(
      await sweep((semaphore) =>
        Effect.gen(function* () {
          const gate = yield* Deferred.make<void>()
          yield* semaphore.withPermits(1)(Deferred.await(gate)).pipe(Effect.forkChild)
          yield* Effect.yieldNow
          return Effect.gen(function* () {
            yield* Effect.yieldNow
            yield* Deferred.succeed(gate, undefined)
          })
        }),
      ),
    )
  })
})
