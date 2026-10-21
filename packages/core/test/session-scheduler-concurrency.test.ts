import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Deferred, Effect, Fiber } from "effect"
import { ProviderDispatch } from "@novaclaw/core/session/runner/provider-dispatch"
import { MAX_BATCH, make } from "@novaclaw/core/session/scheduler"


const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect)
const tick = () => run(Effect.yieldNow.pipe(Effect.andThen(Effect.sleep("20 millis"))))

const forkTracked = <A>(effect: Effect.Effect<A>) => {
  const state = { done: false }
  const fiber = Effect.runFork(effect.pipe(Effect.map((a) => ((state.done = true), a))))
  return { fiber, state }
}

const slotFor = (sessionID: string, sessionClass: string) => ({ sessionID, deviceKey: "spark", sessionClass }) as never
const idleSlot = (sessionID: string, sessionClass: string) =>
  ({ sessionID, deviceKey: "spark", sessionClass, idle: true }) as never
const events = { publish: () => Effect.void } as never

describe("the parent/child deadlock — a join must not hold the device against its own child", () => {
  test("a batch child is admitted while its interactive parent is still SETTLING", async () => {
    const gate = make()
    const toolBlocking = Deferred.makeUnsafe<void>()

    const parent = forkTracked(
      ProviderDispatch.runAndSettle(
        {
          events,
          scheduler: gate,
          sessionID: "parent" as never,
          slot: slotFor("parent", "interactive-focused"),
          maxAttempts: 1,
          hasOutput: () => false,
          attempt: Effect.void,
        },
        () => Deferred.await(toolBlocking),
      ),
    )
    await tick()

    const child = forkTracked(gate.admit(slotFor("child", "sub-agent")))
    await tick()

    expect(child.state.done).toBe(true)

    expect(parent.state.done).toBe(false)

    Deferred.doneUnsafe(toolBlocking, Effect.void)
    await run(Fiber.join(parent.fiber))
    await run(Fiber.join(child.fiber))
  })

  test("the parent keeps its seat through the tool it is waiting on", async () => {
    const gate = make()
    const blocking = Deferred.makeUnsafe<void>()
    const parent = forkTracked(
      ProviderDispatch.runAndSettle(
        {
          events,
          scheduler: gate,
          sessionID: "parent" as never,
          slot: slotFor("parent", "interactive-focused"),
          maxAttempts: 1,
          hasOutput: () => false,
          attempt: Effect.void,
        },
        () => Deferred.await(blocking),
      ),
    )
    await tick()
    const [device] = await run(gate.snapshot())
    expect(device?.inFlightInteractive ?? []).toEqual(["parent"])
    Deferred.doneUnsafe(blocking, Effect.void)
    await run(Fiber.join(parent.fiber))
  })
})

describe("release is idempotent — the in-band call and the net must not fight", () => {
  test("releasing twice frees the device exactly once and never underflows", async () => {
    const gate = make()
    await run(gate.admit(slotFor("ui", "interactive-focused")))
    await run(gate.release(idleSlot("ui", "interactive-focused")))
    await run(gate.release(idleSlot("ui", "interactive-focused")))
    const [device] = await run(gate.snapshot())
    expect(device?.inFlightInteractive ?? []).toEqual([])
    await run(gate.admit(slotFor("other", "interactive-focused")))
    await run(gate.release(idleSlot("ui", "interactive-focused")))
    const [after] = await run(gate.snapshot())
    expect(after?.inFlightInteractive).toEqual(["other"])
  })
})

describe("the failure and interrupt paths — where the net is the ONLY release", () => {
  test("a generation that fails and leaves no work frees the device", async () => {
    const gate = make()
    await run(
      ProviderDispatch.run({
        events,
        scheduler: gate,
        sessionID: "boom" as never,
        slot: slotFor("boom", "interactive-focused"),
        maxAttempts: 1,
        hasOutput: () => false,
        hasMoreWork: () => false,
        attempt: Effect.fail("provider exploded" as never),
      }),
    )
    const [device] = await run(gate.snapshot())
    expect(device?.inFlightInteractive ?? []).toEqual([])
  })

  test("a turn interrupted mid-generation with nothing left to do frees the device", async () => {
    const gate = make()
    const fiber = Effect.runFork(
      ProviderDispatch.run({
        events,
        scheduler: gate,
        sessionID: "cancelled" as never,
        slot: slotFor("cancelled", "interactive-focused"),
        maxAttempts: 1,
        hasOutput: () => false,
        hasMoreWork: () => false,
        attempt: Effect.never,
      }),
    )
    await tick()
    await run(Fiber.interrupt(fiber))
    const [device] = await run(gate.snapshot())
    expect(device?.inFlightInteractive ?? []).toEqual([])
  })

  test("a QUEUED turn that is cancelled does not leak a waiter or wedge the queue", async () => {
    const gate = make()
    await run(gate.admit(slotFor("ui", "interactive-focused")))
    const queued = forkTracked(gate.admit(slotFor("bg", "sub-agent")))
    await tick()
    expect(queued.state.done).toBe(false)
    await run(Fiber.interrupt(queued.fiber))
    await run(gate.release(idleSlot("ui", "interactive-focused")))
    const [device] = await run(gate.snapshot())
    expect(device?.waiting ?? []).toEqual([])
    await run(gate.admit(slotFor("next", "sub-agent")))
    const [after] = await run(gate.snapshot())
    expect(after?.inFlightBatch).toContain("next")
  })
})

describe("lost wakeups and ordering", () => {
  test("a waiter queued BEFORE the release is woken BY it — no lost wakeup", async () => {
    const gate = make()
    await run(gate.admit(slotFor("ui", "interactive-focused")))
    const queued = forkTracked(gate.admit(slotFor("bg", "sub-agent")))
    await tick()
    expect(queued.state.done).toBe(false)
    await run(gate.release(idleSlot("ui", "interactive-focused")))
    await tick()
    expect(queued.state.done).toBe(true)
  })

  test("many batch turns racing one release respect the capacity cap", async () => {
    const gate = make()
    await run(gate.admit(slotFor("ui", "interactive-focused")))
    const racers = Array.from({ length: MAX_BATCH + 4 }, (_, i) =>
      Effect.runFork(gate.admit(slotFor(`bg${i}`, "sub-agent"))),
    )
    await tick()
    await run(gate.release(idleSlot("ui", "interactive-focused")))
    await tick()
    const [device] = await run(gate.snapshot())
    expect(device!.inFlightBatch.length).toBe(MAX_BATCH)
    expect(device!.inFlightBatch.length + device!.waiting.length).toBe(MAX_BATCH + 4)
    await Promise.all(racers.map((f) => run(Fiber.interrupt(f))))
  })

  test("an interactive turn takes the first safe slot without exceeding device capacity", async () => {
    const gate = make()
    for (let i = 0; i < MAX_BATCH; i++) await run(gate.admit(slotFor(`bg${i}`, "sub-agent")))
    const ui = forkTracked(gate.admit(slotFor("ui", "interactive-focused")))
    await tick()
    expect(ui.state.done).toBe(false)
    await run(gate.release(idleSlot("bg0", "sub-agent")))
    await tick()
    expect(ui.state.done).toBe(true)
    const [device] = await run(gate.snapshot())
    expect(device!.inFlightInteractive).toEqual(["ui"])
    expect(device!.inFlightBatch).toHaveLength(MAX_BATCH - 1)
  })
})

describe("re-entrancy — the same session admitted twice", () => {
  test("a re-admitted session does not double-count itself onto the device", async () => {
    const gate = make()
    await run(gate.admit(slotFor("ui", "interactive-focused")))
    await run(gate.admit(slotFor("ui", "interactive-focused")))
    await run(gate.release(idleSlot("ui", "interactive-focused")))
    const [device] = await run(gate.snapshot())
    expect(device?.inFlightInteractive ?? []).toEqual([])
    await run(gate.admit(slotFor("bg", "sub-agent")))
    const [after] = await run(gate.snapshot())
    expect(after?.inFlightBatch).toContain("bg")
  })
})

describe("the seat is marked where tools ACTUALLY run", () => {
  test("a dispatch marks its holder mid-turn BEFORE it settles the tool calls", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "../src/session/runner/provider-dispatch.ts"), "utf8")
    const release = source.indexOf("input.scheduler.release({ ...input.slot, midTurn: true })")
    const settle = source.indexOf("return yield* settle(result, restore)", release)
    expect(release).toBeGreaterThan(-1)
    expect(settle).toBeGreaterThan(release)
    expect(settle - release).toBeLessThan(200)
  })

  test("a settling interactive holder keeps its seat but no longer excludes batch work", async () => {
    const gate = make()
    await run(gate.admit(slotFor("ui", "interactive-focused")))
    const queued = forkTracked(gate.admit(slotFor("bg", "sub-agent")))
    await tick()
    expect(queued.state.done).toBe(false)
    await run(gate.release({ sessionID: "ui", deviceKey: "spark", midTurn: true }))
    await tick()
    expect(queued.state.done).toBe(true)
    const [settling] = await run(gate.snapshot())
    expect(settling!.inFlightInteractive).toEqual(["ui"])
    await run(gate.admit(slotFor("ui", "interactive-focused")))
    const late = forkTracked(gate.admit(slotFor("late", "sub-agent")))
    await tick()
    expect(late.state.done, "a generating interactive holder still keeps new batch work out").toBe(false)
    await run(Fiber.interrupt(late.fiber))
  })
})
