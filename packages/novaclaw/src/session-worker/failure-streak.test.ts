import { expect, test } from "bun:test"
import { WorkerFailureStreak } from "./failure-streak"
import { workerRetryDelayMs } from "./execution"

test("a failure that keeps coming back waits longer each time, even when the stored count was reset", () => {
  const streak = WorkerFailureStreak.make()
  const delays = [1, 2, 3, 4].map(() => workerRetryDelayMs(streak.note("worker-failure: Maximum call stack size exceeded", 1)))
  expect(delays).toEqual([2_000, 4_000, 8_000, 16_000])
  expect(streak.repeating()).toBe("worker-failure: Maximum call stack size exceeded")
  expect(WorkerFailureStreak.repeatingMessage(streak.repeating()!, 16_000)).toContain("(Maximum call stack size exceeded)")
})

test("different failures are not named as one repeating cause, and a larger stored count wins", () => {
  const streak = WorkerFailureStreak.make()
  streak.note("a", 1)
  streak.note("b", 1)
  expect(streak.note("a", 7)).toBe(7)
  expect(streak.repeating()).toBeUndefined()
})
