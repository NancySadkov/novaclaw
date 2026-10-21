import { describe, expect, test } from "bun:test"
import { Deferred, Effect, Exit, Fiber } from "effect"
import * as Scheduler from "effect/Scheduler"
import { SessionWorkerAdmission } from "./admission"

const run = Effect.runPromise
const batch = (sessionID: string) => ({ sessionID, priority: "batch" as const })
const interactive = (sessionID: string) => ({ sessionID, priority: "interactive" as const })
const governing = (sessionID: string) => ({ sessionID, priority: "governing" as const })

describe("session-worker admission", () => {
  test("derives process capacity from the canonical fleet byte ceiling", () => {
    expect(SessionWorkerAdmission.capacity(16 * 1024 * 1024 * 1024 / 3)).toBe(4)
    expect(
      SessionWorkerAdmission.capacity(16 * 1024 * 1024 * 1024 / 3, SessionWorkerAdmission.SOURCE_RESERVATION_BYTES),
    ).toBe(2)
    expect(
      SessionWorkerAdmission.capacity(
        5 * SessionWorkerAdmission.SOURCE_RESERVATION_BYTES,
        SessionWorkerAdmission.SOURCE_RESERVATION_BYTES,
      ),
    ).toBe(5)
    expect(
      SessionWorkerAdmission.capacity(
        SessionWorkerAdmission.SOURCE_RESERVATION_BYTES,
        SessionWorkerAdmission.SOURCE_RESERVATION_BYTES,
      ),
    ).toBe(2)
    expect(
      SessionWorkerAdmission.capacity(
        8 * SessionWorkerAdmission.PACKAGED_RESERVATION_BYTES,
        SessionWorkerAdmission.PACKAGED_RESERVATION_BYTES,
      ),
    ).toBe(8)
    expect(SessionWorkerAdmission.reservationBytes("session-worker.ts")).toBe(
      SessionWorkerAdmission.SOURCE_RESERVATION_BYTES,
    )
    expect(SessionWorkerAdmission.reservationBytes("novaclaw-session-worker.js")).toBe(
      SessionWorkerAdmission.PACKAGED_RESERVATION_BYTES,
    )
  })

  test("background work cannot consume the opened-chat and Nova lanes", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 8 }))
    const release = Deferred.makeUnsafe<void>()
    const backgroundEntered = Deferred.makeUnsafe<void>()
    const controlsEntered = Deferred.makeUnsafe<void>()
    let backgrounds = 0
    let controls = 0
    const hold = (input: ReturnType<typeof batch> | ReturnType<typeof interactive> | ReturnType<typeof governing>) =>
      gate.run(
        input,
        Effect.gen(function* () {
          if (input.priority === "batch" && ++backgrounds === 6) Deferred.doneUnsafe(backgroundEntered, Effect.void)
          if (input.priority !== "batch" && ++controls === 2) Deferred.doneUnsafe(controlsEntered, Effect.void)
          yield* Deferred.await(release)
        }),
      )

    const fibers = Array.from({ length: 6 }, (_, index) => Effect.runFork(hold(batch(`batch-${index}`))))
    await run(Deferred.await(backgroundEntered))
    const queued = Effect.runFork(hold(batch("queued")))
    expect(gate.snapshot().waitingBatch).toEqual(["queued"])

    expect(gate.shouldYield("batch-0")).toBe(false)
    expect(gate.shouldYield("opened")).toBe(false)
    expect(gate.shouldYield("nova")).toBe(false)
    expect(gate.shouldYield("unknown")).toBe(false)

    const opened = Effect.runFork(hold(interactive("opened")))
    const nova = Effect.runFork(hold(governing("nova")))
    await run(Deferred.await(controlsEntered))
    expect(gate.snapshot().active).toHaveLength(8)
    expect(gate.snapshot().active).toContain("opened")
    expect(gate.snapshot().active).toContain("nova")
    expect(gate.snapshot().waitingBatch).toEqual(["queued"])
    expect(gate.shouldYield("batch-0")).toBe(false)
    expect(gate.shouldYield("opened")).toBe(false)
    expect(gate.shouldYield("nova")).toBe(false)

    await run(Deferred.succeed(release, undefined))
    await Promise.all([...fibers, queued, opened, nova].map((fiber) => run(Fiber.join(fiber))))
  })

  test("the normal six-slot process admits four batch workers concurrently", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 6 }))
    const release = Deferred.makeUnsafe<void>()
    const allEntered = Deferred.makeUnsafe<void>()
    let entered = 0
    const fibers = Array.from({ length: 4 }, (_, index) =>
      Effect.runFork(
        gate.run(
          batch(`worker-${index}`),
          Effect.gen(function* () {
            if (++entered === 4) Deferred.doneUnsafe(allEntered, Effect.void)
            yield* Deferred.await(release)
          }),
        ),
      ),
    )

    await run(Deferred.await(allEntered))
    expect(gate.snapshot().active).toHaveLength(4)
    expect(gate.snapshot().waitingBatch).toEqual([])

    await run(Deferred.succeed(release, undefined))
    await Promise.all(fibers.map((fiber) => run(Fiber.join(fiber))))
  })

  test("a queued background worker is admitted beside a full interactive fleet", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 4 }))
    const releases = new Map<string, Deferred.Deferred<void>>()
    const releaseOf = (id: string) => {
      const deferred = Deferred.makeUnsafe<void>()
      releases.set(id, deferred)
      return deferred
    }
    const filled = Deferred.makeUnsafe<void>()
    const order: string[] = []
    let entered = 0
    const hold = (id: string, input: ReturnType<typeof batch> | ReturnType<typeof interactive> | ReturnType<typeof governing>) =>
      gate.run(
        input,
        Effect.gen(function* () {
          order.push(id)
          if (++entered === 4) Deferred.doneUnsafe(filled, Effect.void)
          yield* Deferred.await(releaseOf(id))
        }),
      )
    const holders = [
      ["nova", governing("nova")],
      ["chat-a", interactive("chat-a")],
      ["chat-b", interactive("chat-b")],
      ["chat-c", interactive("chat-c")],
    ] as const
    const workers = holders.map(([id, input]) => Effect.runFork(hold(id, input)))
    await run(Deferred.await(filled))
    expect(gate.snapshot().active).toHaveLength(4)

    const background = Effect.runFork(hold("background", batch("background")))
    const lateChat = Effect.runFork(hold("late-chat", interactive("late-chat")))
    expect(gate.snapshot().waitingBatch).toEqual(["background"])
    expect(gate.snapshot().waitingInteractive).toEqual(["late-chat"])

    await run(Deferred.succeed(releases.get("chat-a")!, undefined))
    await run(Fiber.join(workers[1]!))
    expect(order).toContain("background")
    expect(order).not.toContain("late-chat")

    await Promise.all([...workers, background, lateChat].map((fiber) => run(Fiber.interrupt(fiber))))
  })

  test("opening an active background session immediately frees its batch share", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 4 }))
    const release = Deferred.makeUnsafe<void>()
    const twoEntered = Deferred.makeUnsafe<void>()
    const thirdEntered = Deferred.makeUnsafe<void>()
    let entered = 0
    const worker = (id: string) =>
      gate.run(
        batch(id),
        Effect.gen(function* () {
          entered++
          if (entered === 2) Deferred.doneUnsafe(twoEntered, Effect.void)
          if (id === "third") Deferred.doneUnsafe(thirdEntered, Effect.void)
          yield* Deferred.await(release)
        }),
      )
    const first = Effect.runFork(worker("first"))
    const second = Effect.runFork(worker("second"))
    await run(Deferred.await(twoEntered))
    const third = Effect.runFork(worker("third"))
    expect(gate.snapshot().waitingBatch).toEqual(["third"])

    gate.reprioritize("first", "interactive")
    await run(Deferred.await(thirdEntered))
    expect(gate.snapshot().active).toHaveLength(3)
    expect(gate.snapshot().waitingBatch).toEqual([])

    await run(Deferred.succeed(release, undefined))
    await Promise.all([first, second, third].map((fiber) => run(Fiber.join(fiber))))
  })

  test("never admits more resident workers than reserved capacity", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 2 }))
    const release = Deferred.makeUnsafe<void>()
    const admitted = Deferred.makeUnsafe<void>()
    let active = 0
    let peak = 0
    const worker = (id: string) =>
      gate.run(
        batch(id),
        Effect.gen(function* () {
          active++
          peak = Math.max(peak, active)
          if (active === 2) Deferred.doneUnsafe(admitted, Effect.void)
          yield* Deferred.await(release)
          active--
        }),
      )
    const fibers = [Effect.runFork(worker("one")), Effect.runFork(worker("two")), Effect.runFork(worker("three"))]

    await run(Deferred.await(admitted))
    expect(active).toBe(2)
    expect(peak).toBe(2)
    expect(gate.snapshot().waitingBatch).toEqual(["three"])

    await run(Deferred.succeed(release, undefined))
    await Promise.all(fibers.map((fiber) => run(Fiber.join(fiber))))
    expect(active).toBe(0)
  })

  test("an interactive turn jumps ahead of queued batch work", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 1 }))
    const holderRelease = Deferred.makeUnsafe<void>()
    const holderEntered = Deferred.makeUnsafe<void>()
    const order: string[] = []
    const holder = Effect.runFork(
      gate.run(
        batch("holder"),
        Effect.gen(function* () {
          yield* Deferred.succeed(holderEntered, undefined)
          yield* Deferred.await(holderRelease)
        }),
      ),
    )
    await run(Deferred.await(holderEntered))
    const queuedBatch = Effect.runFork(
      gate.run(
        batch("batch"),
        Effect.sync(() => order.push("batch")),
      ),
    )
    const queuedInteractive = Effect.runFork(
      gate.run(
        interactive("interactive"),
        Effect.sync(() => order.push("interactive")),
      ),
    )
    expect(gate.snapshot().waitingInteractive).toEqual(["interactive"])
    expect(gate.snapshot().waitingBatch).toEqual(["batch"])

    await run(Deferred.succeed(holderRelease, undefined))
    await run(Fiber.join(holder))
    await Promise.all([run(Fiber.join(queuedBatch)), run(Fiber.join(queuedInteractive))])
    expect(order).toEqual(["interactive", "batch"])
  })

  test("opening a queued chat promotes it ahead of older background work", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 1 }))
    const release = Deferred.makeUnsafe<void>()
    const entered = Deferred.makeUnsafe<void>()
    const order: string[] = []
    const holder = Effect.runFork(
      gate.run(
        batch("holder"),
        Effect.gen(function* () {
          yield* Deferred.succeed(entered, undefined)
          yield* Deferred.await(release)
        }),
      ),
    )
    await run(Deferred.await(entered))
    const older = Effect.runFork(
      gate.run(
        batch("older"),
        Effect.sync(() => order.push("older")),
      ),
    )
    const opened = Effect.runFork(
      gate.run(
        batch("opened"),
        Effect.sync(() => order.push("opened")),
      ),
    )
    gate.reprioritize("opened", "interactive")

    expect(gate.snapshot().waitingInteractive).toEqual(["opened"])
    await run(Deferred.succeed(release, undefined))
    await run(Fiber.join(holder))
    await Promise.all([run(Fiber.join(older)), run(Fiber.join(opened))])
    expect(order).toEqual(["opened", "older"])
  })

  test("Nova jumps ahead of an opened chat and background work", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 1 }))
    const release = Deferred.makeUnsafe<void>()
    const entered = Deferred.makeUnsafe<void>()
    const order: string[] = []
    const holder = Effect.runFork(
      gate.run(
        batch("holder"),
        Effect.gen(function* () {
          yield* Deferred.succeed(entered, undefined)
          yield* Deferred.await(release)
        }),
      ),
    )
    await run(Deferred.await(entered))
    const background = Effect.runFork(
      gate.run(
        batch("background"),
        Effect.sync(() => order.push("background")),
      ),
    )
    const opened = Effect.runFork(
      gate.run(
        interactive("opened"),
        Effect.sync(() => order.push("opened")),
      ),
    )
    const nova = Effect.runFork(
      gate.run(
        governing("nova"),
        Effect.sync(() => order.push("nova")),
      ),
    )

    expect(gate.snapshot().waitingGoverning).toEqual(["nova"])
    await run(Deferred.succeed(release, undefined))
    await run(Fiber.join(holder))
    await Promise.all([run(Fiber.join(background)), run(Fiber.join(opened)), run(Fiber.join(nova))])
    expect(order).toEqual(["nova", "opened", "background"])
  })

  test("an interrupted waiter leaks no permit", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 2 }))
    const holdersRelease = Deferred.makeUnsafe<void>()
    const admitted = Deferred.makeUnsafe<void>()
    let active = 0
    const holder = (id: string) =>
      gate.run(
        batch(id),
        Effect.gen(function* () {
          active++
          if (active === 2) Deferred.doneUnsafe(admitted, Effect.void)
          yield* Deferred.await(holdersRelease)
        }),
      )
    const holders = [Effect.runFork(holder("one")), Effect.runFork(holder("two"))]
    await run(Deferred.await(admitted))
    const queued = Effect.runFork(gate.run(batch("cancelled"), Effect.void))
    expect(gate.snapshot().waitingBatch).toEqual(["cancelled"])

    await run(Fiber.interrupt(queued))
    expect(gate.snapshot().waitingBatch).toEqual([])
    await run(Deferred.succeed(holdersRelease, undefined))
    await Promise.all(holders.map((fiber) => run(Fiber.join(fiber))))

    await run(gate.run(batch("next"), Effect.void))
    expect(gate.snapshot().active).toEqual([])
  })

  test("a worker interrupted at any step of its admission leaves no slot held", async () => {
    const STEPS_SWEPT = 40
    const outcomes: { readonly yields: number; readonly interrupted: boolean; readonly held: readonly string[] }[] = []
    for (const queued of [false, true]) {
      for (let yields = 0; yields < STEPS_SWEPT; yields++) {
        const gate = await run(SessionWorkerAdmission.make({ capacity: 1 }))
        const holderRelease = Deferred.makeUnsafe<void>()
        const holder = queued ? Effect.runFork(gate.run(batch("holder"), Deferred.await(holderRelease))) : undefined
        if (holder !== undefined) await run(Effect.yieldNow)
        const worker = Effect.runFork(
          gate.run(batch("worker"), Effect.void).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 3)),
        )
        if (holder !== undefined) {
          await run(Effect.yieldNow)
          await run(Deferred.succeed(holderRelease, undefined))
          await run(Fiber.join(holder))
        }
        await run(
          Effect.gen(function* () {
            for (let step = 0; step < yields; step++) yield* Effect.yieldNow
            yield* Fiber.interrupt(worker)
          }),
        )
        const exit = await run(Fiber.await(worker))
        outcomes.push({ yields, interrupted: Exit.isFailure(exit), held: gate.snapshot().active })
      }
    }
    expect(outcomes.some((outcome) => outcome.interrupted)).toBe(true)
    expect(outcomes.some((outcome) => !outcome.interrupted)).toBe(true)
    expect(outcomes.filter((outcome) => outcome.held.length > 0)).toEqual([])
  })

  test("failure releases capacity for the next queued worker", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 1 }))
    const failed = await run(gate.run(batch("failed"), Effect.fail("boom")).pipe(Effect.exit))
    expect(failed._tag).toBe("Failure")
    await run(gate.run(batch("next"), Effect.void))
    expect(gate.snapshot().active).toEqual([])
  })

  test("a queued peer waits for a free slot instead of rotating a running one", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 2 }))
    const releaseFirst = Deferred.makeUnsafe<void>()
    const releaseSecond = Deferred.makeUnsafe<void>()
    const releaseOfficer = Deferred.makeUnsafe<void>()
    const order: string[] = []
    const hold = (id: string, release: Deferred.Deferred<void>) => gate.run(batch(id), Effect.gen(function* () {
      order.push(id)
      expect(gate.snapshot().active.length).toBeLessThanOrEqual(2)
      yield* Deferred.await(release)
    }))
    const first = Effect.runFork(hold("manager-a", releaseFirst))
    const second = Effect.runFork(hold("manager-b", releaseSecond))
    expect(gate.shouldYield("manager-a")).toBe(false)
    const officer = Effect.runFork(hold("builder", releaseOfficer))
    expect(gate.shouldYield("manager-a")).toBe(false)
    expect(gate.shouldYield("manager-b")).toBe(false)
    await run(Deferred.succeed(releaseFirst, undefined))
    await run(Fiber.join(first))
    const resumed = Effect.runFork(gate.run(batch("manager-a"), Effect.sync(() => order.push("manager-a-resumed"))))
    expect(gate.snapshot().active).toEqual(["manager-b", "builder"])
    expect(gate.snapshot().waitingBatch).toEqual(["manager-a"])
    await run(Deferred.succeed(releaseOfficer, undefined))
    await run(Fiber.join(officer))
    await run(Fiber.join(resumed))
    await run(Deferred.succeed(releaseSecond, undefined))
    await run(Fiber.join(second))
    expect(order).toEqual(["manager-a", "manager-b", "builder", "manager-a-resumed"])
    expect(gate.snapshot().active).toEqual([])
  })

  test("a batch peer queued behind a batch peer is not a reason to stop", async () => {
    const gate = await run(SessionWorkerAdmission.make({ capacity: 4 }))
    const release = Deferred.makeUnsafe<void>()
    const hold = (sessionID: string) =>
      gate.run(
        batch(sessionID),
        Effect.gen(function* () {
          yield* Deferred.await(release)
        }),
      )

    const first = Effect.runFork(hold("officer-1"))
    const second = Effect.runFork(hold("officer-2"))
    await run(Effect.sleep(20))
    const queued = Effect.runFork(hold("officer-3"))
    await run(Effect.sleep(20))

    expect(gate.snapshot().active).toEqual(["officer-1", "officer-2"])
    expect(gate.snapshot().waitingBatch).toEqual(["officer-3"])
    expect(gate.shouldYield("officer-1")).toBe(false)
    expect(gate.shouldYield("officer-2")).toBe(false)

    await run(Deferred.succeed(release, undefined))
    await Promise.all([first, second, queued].map((fiber) => run(Fiber.join(fiber))))
  })

  test("by default every session is admitted at once and nothing is asked to yield", async () => {
    const gate = await run(SessionWorkerAdmission.make())
    const release = Deferred.makeUnsafe<void>()
    const hold = (sessionID: string) =>
      gate.run(
        batch(sessionID),
        Effect.gen(function* () {
          yield* Deferred.await(release)
        }),
      )

    const officers = Array.from({ length: 12 }, (_, index) => Effect.runFork(hold(`officer-${index}`)))
    await run(Effect.sleep(20))
    expect(gate.snapshot().active).toHaveLength(12)
    expect(gate.snapshot().waitingBatch).toEqual([])
    for (let index = 0; index < 12; index++) expect(gate.shouldYield(`officer-${index}`)).toBe(false)

    await run(Deferred.succeed(release, undefined))
    await Promise.all(officers.map((fiber) => run(Fiber.join(fiber))))
    expect(gate.snapshot().active).toEqual([])
  })
})
