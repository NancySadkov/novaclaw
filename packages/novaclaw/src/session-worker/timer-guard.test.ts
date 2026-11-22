import { afterEach, expect, test } from "bun:test"
import { Effect } from "effect"
import { TimerGuard } from "./timer-guard"

const realSetImmediate = globalThis.setImmediate
const realClearImmediate = globalThis.clearImmediate
const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout

afterEach(() => {
  globalThis.setImmediate = realSetImmediate
  globalThis.clearImmediate = realClearImmediate
  globalThis.setTimeout = realSetTimeout
  globalThis.clearTimeout = realClearTimeout
})

const dropEveryImmediate = () => {
  globalThis.setImmediate = ((() => ({ dropped: true })) as unknown) as typeof setImmediate
  globalThis.clearImmediate = (() => undefined) as typeof clearImmediate
}

let droppedID = 1_000_000
const dropEveryTimeout = () => {
  globalThis.setTimeout = ((() => {
    const id = ++droppedID
    return { [Symbol.toPrimitive]: () => id, unref() {}, ref() {} }
  }) as unknown) as typeof setTimeout
  globalThis.clearTimeout = (() => undefined) as typeof clearTimeout
}

const yieldingProgram = () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let steps = 0
      for (let index = 0; index < 50; index++) {
        yield* Effect.yieldNow
        steps++
      }
      return steps
    }),
  )

test("🔴 Effect freezes when the platform drops a setImmediate, and the guard brings it back", async () => {
  dropEveryImmediate()
  expect(await Promise.race([yieldingProgram(), Bun.sleep(400).then(() => "frozen" as const)])).toBe("frozen")
  const rescues: TimerGuard.Rescue[] = []
  const remove = TimerGuard.install({ overdueMs: 20, checkMs: 10, onRescue: (rescue) => rescues.push(rescue) })
  try {
    expect(await Promise.race([yieldingProgram(), Bun.sleep(5_000).then(() => "still frozen" as const)])).toBe(50)
    expect(rescues.some((rescue) => rescue.kind === "immediate")).toBe(true)
  } finally {
    remove()
  }
})

test("🔴 an Effect.sleep whose setTimeout the platform drops never resumes, and the guard resumes it", async () => {
  dropEveryTimeout()
  const sleeper = () => Effect.runPromise(Effect.sleep("30 millis").pipe(Effect.as("woke" as const)))
  expect(await Promise.race([sleeper(), Bun.sleep(400).then(() => "frozen" as const)])).toBe("frozen")
  const rescues: TimerGuard.Rescue[] = []
  const remove = TimerGuard.install({ overdueMs: 40, checkMs: 10, onRescue: (rescue) => rescues.push(rescue) })
  try {
    expect(await Promise.race([sleeper(), Bun.sleep(5_000).then(() => "still frozen" as const)])).toBe("woke")
    expect(rescues.some((rescue) => rescue.kind === "timeout")).toBe(true)
  } finally {
    remove()
  }
})

test("a timer the platform delivers runs exactly once, and a cleared one never runs, by object or by id", async () => {
  const remove = TimerGuard.install({ overdueMs: 5, checkMs: 5 })
  try {
    let immediateRuns = 0
    setImmediate(() => immediateRuns++)
    let timeoutRuns = 0
    setTimeout(() => timeoutRuns++, 10)
    let clearedRuns = 0
    clearImmediate(setImmediate(() => clearedRuns++))
    clearTimeout(setTimeout(() => clearedRuns++, 10))
    const byID = setTimeout(() => clearedRuns++, 10)
    clearTimeout(Number(byID) as unknown as ReturnType<typeof setTimeout>)
    await Bun.sleep(120)
    expect(immediateRuns).toBe(1)
    expect(timeoutRuns).toBe(1)
    expect(clearedRuns).toBe(0)
  } finally {
    remove()
  }
})

test("a refreshed timer is not rescued before its new deadline", async () => {
  const remove = TimerGuard.install({ overdueMs: 30, checkMs: 5 })
  try {
    let runs = 0
    const handle = setTimeout(() => runs++, 60)
    await Bun.sleep(40)
    handle.refresh()
    await Bun.sleep(50)
    expect(runs).toBe(0)
    await Bun.sleep(80)
    expect(runs).toBe(1)
  } finally {
    remove()
  }
})

test("removing the guard restores the platform functions", () => {
  const remove = TimerGuard.install()
  expect(globalThis.setTimeout).not.toBe(realSetTimeout)
  remove()
  expect(globalThis.setImmediate).toBe(realSetImmediate)
  expect(globalThis.clearImmediate).toBe(realClearImmediate)
  expect(globalThis.setTimeout).toBe(realSetTimeout)
  expect(globalThis.clearTimeout).toBe(realClearTimeout)
})
