import { afterEach, describe, expect, test } from "bun:test"
import { Cause, Deferred, Effect, Exit, Fiber, Layer } from "effect"
import { ConfigStoreWrite } from "../config-store-write"
import { SettingsConfigStore } from "../settings-config-store"
import {
  DEFAULT_MIN_RUN_MS,
  focusClass,
  hasForegroundPriority,
  hasHumanViewer,
  MAX_BATCH,
  make,
  onSeat,
  seat,
  Service,
  configuredLayer,
} from "./scheduler"

const run = <A>(effect: Effect.Effect<A>) => Effect.runPromise(effect)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => {
  delete process.env.NOVACLAW_DISABLE_SCHEDULER
})

describe("the slice book survives a restart", () => {
  const queueBecomes = async (gate: ReturnType<typeof make>, expected: readonly string[]) => {
    const deadline = Date.now() + 2_000
    for (;;) {
      const queue = (await run(gate.snapshot()))[0]?.queue ?? []
      if (JSON.stringify(queue) === JSON.stringify(expected)) return
      if (Date.now() > deadline) return
      await sleep(5)
    }
  }

  test("a restarted instance RESUMES an officer's slice instead of handing it a fresh hour", async () => {
    let clock = 0
    const first = make({ now: () => clock })
    await run(
      first.admit({ sessionID: "holder", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 3_600_000 }),
    )
    clock = 55 * 60_000
    await run(first.release({ sessionID: "holder", deviceKey: "d" }))
    const book = first.book()
    expect(book).toEqual({ "d|holder": 3_300_000 })

    const resumed = make({ now: () => clock, restored: book })
    const peer = Effect.runFork(resumed.admit({ sessionID: "peer", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 3_600_000 }))
    await sleep(20)
    const other = Effect.runFork(resumed.admit({ sessionID: "other", deviceKey: "d", sessionClass: "goal-oriented", minRunMs: 3_600_000 }))
    await sleep(20)
    const back = Effect.runFork(resumed.admit({ sessionID: "holder", deviceKey: "d", sessionClass: "goal-oriented", minRunMs: 3_600_000 }))
    await queueBecomes(resumed, ["holder", "other"])
    expect((await run(resumed.snapshot()))[0]!.queue).toEqual(["holder", "other"])

    const amnesiac = make({ now: () => clock })
    const amnesiacPeer = Effect.runFork(amnesiac.admit({ sessionID: "peer", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }))
    await sleep(20)
    const amnesiacOther = Effect.runFork(amnesiac.admit({ sessionID: "other", deviceKey: "d", sessionClass: "goal-oriented" }))
    await sleep(20)
    const amnesiacBack = Effect.runFork(amnesiac.admit({ sessionID: "holder", deviceKey: "d", sessionClass: "goal-oriented" }))
    await queueBecomes(amnesiac, ["other", "holder"])
    expect((await run(amnesiac.snapshot()))[0]!.queue).toEqual(["other", "holder"])

    await run(Fiber.interrupt(peer))
    await run(Fiber.interrupt(other))
    await run(Fiber.interrupt(back))
    await run(Fiber.interrupt(amnesiacPeer))
    await run(Fiber.interrupt(amnesiacOther))
    await run(Fiber.interrupt(amnesiacBack))
  })

  test("a LAPSED slice is not remembered, and an evicted session leaves the book", async () => {
    let clock = 0
    const gate = make({ now: () => clock })
    await run(gate.admit({ sessionID: "spent", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 60_000 }))
    clock = 90_000
    await run(gate.release({ idle: true, sessionID: "spent", deviceKey: "d" }))
    expect(gate.book()).toEqual({})

    clock = 0
    await run(gate.admit({ sessionID: "gone", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 60_000 }))
    clock = 1_000
    await run(gate.release({ idle: true, sessionID: "gone", deviceKey: "d" }))
    expect(gate.book()).toEqual({ "d|gone": 1_000 })
    await run(gate.evict("gone"))
    expect(gate.book()).toEqual({})
  })

  test("the book is reported on release, which is the only moment chargeable time is banked", async () => {
    let reported: Readonly<Record<string, number>> = {}
    let clock = 0
    const gate = make({ now: () => clock, onBook: (book) => (reported = book) })
    await run(gate.admit({ sessionID: "s", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 60_000 }))
    expect(reported).toEqual({})
    clock = 7_000
    await run(gate.release({ idle: true, sessionID: "s", deviceKey: "d" }))
    expect(reported).toEqual({ "d|s": 7_000 })
  })
})

describe("an officer's own scheduler slice", () => {
  test("overrides the device's slice in the accounting", async () => {
    let clock = 0
    const own = make({ now: () => clock })
    await run(
      own.admit({ sessionID: "a", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 3_600_000, sliceMs: 600_000 }),
    )
    clock = 700_000
    await run(own.release({ idle: true, sessionID: "a", deviceKey: "d" }))
    expect(own.book()).toEqual({})

    clock = 0
    const device = make({ now: () => clock })
    await run(device.admit({ sessionID: "a", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 3_600_000 }))
    clock = 700_000
    await run(device.release({ idle: true, sessionID: "a", deviceKey: "d" }))
    expect(device.book()).toEqual({ "d|a": 700_000 })
  })

  test("a slice is held by a seat or by unspent time on it, never by a place in line", async () => {
    let clock = 0
    const gate = make({ now: () => clock })
    await run(gate.admit({ sessionID: "a", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 3_600_000 }))
    expect(await run(gate.sliceHeld({ sessionID: "a", deviceKey: "d" }))).toBe(true)
    expect(await run(gate.sliceHeld({ sessionID: "a", deviceKey: "elsewhere" }))).toBe(false)
    const waiter = Effect.runFork(gate.admit({ sessionID: "b", deviceKey: "d", sessionClass: "goal-oriented" }))
    await sleep(5)
    expect(await run(gate.sliceHeld({ sessionID: "b", deviceKey: "d" }))).toBe(false)
    clock = 1_000
    await run(gate.release({ idle: true, sessionID: "a", deviceKey: "d" }))
    expect(await run(gate.sliceHeld({ sessionID: "a", deviceKey: "d" }))).toBe(true)
    await run(Fiber.await(waiter))
  })

  test("releasing a device a session only waits for takes it out of the line", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "holder", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }))
    const waiter = Effect.runFork(gate.admit({ sessionID: "queued", deviceKey: "d", sessionClass: "goal-oriented" }))
    await sleep(5)
    expect((await run(gate.snapshot()))[0]?.queue).toEqual(["queued"])
    await run(gate.release({ idle: true, sessionID: "queued", deviceKey: "d" }))
    expect((await run(gate.snapshot()))[0]?.queue).toEqual([])
    const ended = await run(Fiber.await(waiter))
    expect(Exit.isFailure(ended) && Cause.hasInterrupts(ended.cause)).toBe(true)
    await run(gate.release({ idle: true, sessionID: "holder", deviceKey: "d" }))
    expect((await run(gate.snapshot()))[0]?.inFlightBatch).toEqual([])
  })
})

describe("session scheduler admission gate", () => {
  test("the device settings reload reaches the live scheduler without a new admission", async () => {
    let concurrency = 3
    const registrations = ConfigStoreWrite.registeredReloads("devices")
    const settings = SettingsConfigStore.Service.of({
      all: () => Effect.succeed({ devices: { d: { concurrency } } }),
    } as never)
    await Effect.runPromise(
      Effect.gen(function* () {
        const gate = yield* Service
        expect(ConfigStoreWrite.registeredReloads("devices")).toBeGreaterThan(0)
        for (const sessionID of ["a", "b", "c"])
          yield* gate.admit({ sessionID, deviceKey: "d", sessionClass: "goal-oriented", concurrency: 3 })
        concurrency = 1
        yield* ConfigStoreWrite.refreshDomain("devices")
        expect((yield* gate.snapshot())[0]!.concurrency).toBe(1)
        yield* gate.awaitRevocation({ sessionID: "c", deviceKey: "d" })
      }).pipe(
        Effect.provide(configuredLayer.pipe(Layer.provide(Layer.succeed(SettingsConfigStore.Service, settings)))),
      ),
    )
    expect(ConfigStoreWrite.registeredReloads("devices")).toBe(registrations)
  })

  test("only a chat with an attached human enters the immediate foreground lane", () => {
    expect(hasHumanViewer({ viewers: [{ kind: "human" }] })).toBe(true)
    expect(hasHumanViewer({ viewers: [{ kind: "agent" }, { kind: "peer" }] })).toBe(false)
    expect(focusClass("interactive", true)).toBe("interactive-focused")
    expect(focusClass("interactive-focused", false)).toBe("interactive")
    expect(focusClass("sub-agent", false)).toBe("sub-agent")
  })

  test("Nova stays foreground on Home; Home gives no other tab priority", () => {
    const home = { viewers: [] }
    expect(hasForegroundPriority("nova", home)).toBe(true)
    expect(hasForegroundPriority("theron", home)).toBe(false)
    expect(hasForegroundPriority("theron", { viewers: [{ kind: "human" }] })).toBe(true)
  })

  describe("seat", () => {
    test("is the officer's own turn admission on the device that session runs on", () => {
      expect(
        seat("ses_officer", { key: "d", concurrency: 2, minRunMs: 5, locality: "lan" }, {
          type: "goal-oriented",
          priority: 3,
          sliceMs: 60_000,
          background: true,
        }),
      ).toEqual({
        sessionID: "ses_officer",
        deviceKey: "d",
        sessionClass: "goal-oriented",
        background: true,
        priority: 3,
        concurrency: 2,
        minRunMs: 5,
        sliceMs: 60_000,
        locality: "lan",
      })
    })

    test("omits absent optionals rather than writing them undefined", () => {
      expect(seat("ses_officer", { key: "d" })).toEqual({
        sessionID: "ses_officer",
        deviceKey: "d",
        sessionClass: "interactive",
      })
    })
  })

  test("an unattended interactive root shares bounded capacity instead of bypassing it", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "root-1", deviceKey: "d", sessionClass: "interactive", concurrency: 1 }))
    let admitted = false
    const second = Effect.runFork(
      gate
        .admit({ sessionID: "root-2", deviceKey: "d", sessionClass: "interactive", concurrency: 1 })
        .pipe(Effect.map(() => (admitted = true))),
    )
    await sleep(20)
    expect(admitted).toBe(false)
    await run(gate.release({ idle: true, sessionID: "root-1", deviceKey: "d" }))
    await run(Fiber.await(second))
    expect(admitted).toBe(true)
  })

  test("foreground is next without exceeding a saturated device's hard cap", async () => {
    const gate = make()
    for (let i = 1; i <= MAX_BATCH; i++)
      await run(gate.admit({ sessionID: `b${i}`, deviceKey: "d", sessionClass: "goal-oriented" }))
    let admitted = false
    const ui = Effect.runFork(
      gate
        .admit({ sessionID: "ui", deviceKey: "d", sessionClass: "interactive-focused" })
        .pipe(Effect.map(() => (admitted = true))),
    )
    await sleep(20)
    expect(admitted).toBe(false)
    expect((await run(gate.snapshot()))[0]!.waiting).toContain("ui")
    await run(gate.release({ idle: true, sessionID: "b1", deviceKey: "d" }))
    await run(Fiber.await(ui))
    const [device] = await run(gate.snapshot())
    expect(device!.inFlightInteractive).toEqual(["ui"])
    expect(device!.inFlightBatch.length).toBe(MAX_BATCH - 1)
    expect(device!.waiting).toEqual([])
  })

  test("batch waits while an interactive turn is generating; drains on release", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "ui", deviceKey: "d", sessionClass: "interactive-focused" }))
    let admitted = false
    const fiber = Effect.runFork(
      gate.admit({ sessionID: "bg", deviceKey: "d", sessionClass: "sub-agent" }).pipe(
        Effect.map(() => {
          admitted = true
        }),
      ),
    )
    await sleep(20)
    expect(admitted).toBe(false)
    await run(gate.release({ idle: true, sessionID: "ui", deviceKey: "d" }))
    await run(Fiber.await(fiber))
    expect(admitted).toBe(true)
  })

  test("MAX_BATCH cap: the next batch session waits for a slot", async () => {
    const gate = make()
    for (let i = 1; i <= MAX_BATCH; i++)
      await run(gate.admit({ sessionID: `b${i}`, deviceKey: "d", sessionClass: "goal-oriented" }))
    let admitted = false
    const fiber = Effect.runFork(
      gate.admit({ sessionID: "waiting", deviceKey: "d", sessionClass: "goal-oriented" }).pipe(
        Effect.map(() => {
          admitted = true
        }),
      ),
    )
    await sleep(20)
    expect(admitted).toBe(false)
    await run(gate.release({ idle: true, sessionID: "b1", deviceKey: "d" }))
    await run(Fiber.await(fiber))
    expect(admitted).toBe(true)
  })

  test("device concurrency overrides the fallback cap and locality is observable", async () => {
    const gate = make()
    await run(
      gate.admit({
        sessionID: "b1",
        deviceKey: "spark",
        sessionClass: "goal-oriented",
        concurrency: 1,
        locality: "lan",
      }),
    )
    let admitted = false
    const fiber = Effect.runFork(
      gate
        .admit({
          sessionID: "b2",
          deviceKey: "spark",
          sessionClass: "goal-oriented",
          concurrency: 1,
          locality: "lan",
        })
        .pipe(Effect.map(() => (admitted = true))),
    )
    await sleep(20)
    const [device] = await run(gate.snapshot())
    expect(admitted).toBe(false)
    expect(device).toMatchObject({ deviceKey: "spark", concurrency: 1, locality: "lan" })
    await run(gate.release({ idle: true, sessionID: "b1", deviceKey: "spark" }))
    await run(Fiber.await(fiber))
    expect(admitted).toBe(true)
  })

  test("🔴 an admission with no concurrency never widens a pinned device", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "pinned", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }))
    let admitted = false
    const fiber = Effect.runFork(
      gate
        .admit({ sessionID: "carryless", deviceKey: "d", sessionClass: "goal-oriented" })
        .pipe(Effect.map(() => (admitted = true))),
    )
    await sleep(20)
    const [device] = await run(gate.snapshot())
    expect(device!.concurrency).toBe(1)
    expect(admitted).toBe(false)
    expect(device!.inFlightBatch).toEqual(["pinned"])
    expect(device!.waiting).toEqual(["carryless"])
    await run(gate.release({ idle: true, sessionID: "pinned", deviceKey: "d" }))
    await run(Fiber.await(fiber))
    expect(admitted).toBe(true)
  })

  test("🔴 an UNCONTESTED holder's lapsed slice rolls over instead of pinning at zero", async () => {
    const gate = make()
    await run(
      gate.admit({
        sessionID: "ses_geryon",
        deviceKey: "d",
        sessionClass: "goal-oriented",
        concurrency: 1,
        minRunMs: 200,
      }),
    )
    const atGrant = (await run(gate.snapshot()))[0]!
    expect(atGrant.inFlightHoldMs!.ses_geryon!).toBeGreaterThan(0)

    await sleep(600)

    const later = (await run(gate.snapshot()))[0]!
    expect(later.inFlightBatch).toEqual(["ses_geryon"])
    expect(later.waiting).toEqual([])
    expect(later.inFlightHoldMs!.ses_geryon!).toBeGreaterThan(0)
  })

  test("🔴 a holder is asked to yield when its slice lapses, and the queue's head takes the device", async () => {
    const gate = make()
    await run(
      gate.admit({
        sessionID: "ses_geryon",
        deviceKey: "d",
        sessionClass: "goal-oriented",
        concurrency: 1,
        minRunMs: 60,
      }),
    )
    let ran = false
    const lamprias = Effect.runFork(
      gate
        .admit({ sessionID: "ses_lamprias", deviceKey: "d", sessionClass: "goal-oriented" })
        .pipe(Effect.map(() => (ran = true))),
    )
    await sleep(20)
    let device = (await run(gate.snapshot()))[0]!
    expect(device.inFlightBatch).toEqual(["ses_geryon"])
    expect(device.waiting).toEqual(["ses_lamprias"])
    expect(ran).toBe(false)

    expect(await run(Fiber.join(Effect.runFork(gate.awaitRevocation({ sessionID: "ses_geryon", deviceKey: "d" }))))).toBe(
      true,
    )
    await run(gate.release({ idle: true, sessionID: "ses_geryon", deviceKey: "d" }))
    await run(Fiber.await(lamprias))
    device = (await run(gate.snapshot()))[0]!
    expect(device.inFlightBatch).toEqual(["ses_lamprias"])
    expect(device.waiting).toEqual([])
    expect(ran).toBe(true)
  })

  test("the queue is FIFO: the first freed seat goes to the session that waited longest", async () => {
    const gate = make()
    for (let i = 1; i <= MAX_BATCH; i++)
      await run(gate.admit({ sessionID: `b${i}`, deviceKey: "d", sessionClass: "goal-oriented" }))
    const order: string[] = []
    const first = Effect.runFork(
      gate.admit({ sessionID: "first", deviceKey: "d", sessionClass: "goal-oriented" }).pipe(
        Effect.map(() => order.push("first")),
      ),
    )
    await sleep(20)
    const second = Effect.runFork(
      gate.admit({ sessionID: "second", deviceKey: "d", sessionClass: "goal-oriented" }).pipe(
        Effect.map(() => order.push("second")),
      ),
    )
    await sleep(20)
    expect((await run(gate.snapshot()))[0]!.queue).toEqual(["first", "second"])

    await run(gate.release({ idle: true, sessionID: "b1", deviceKey: "d" }))
    await run(Fiber.await(first))
    await run(gate.release({ idle: true, sessionID: "b2", deviceKey: "d" }))
    await run(Fiber.await(second))
    expect(order).toEqual(["first", "second"])
  })

  test("a session inside its slice is served before a cold peer that queued earlier", async () => {
    let clock = 0
    const gate = make({ now: () => clock })
    await run(
      gate.admit({
        sessionID: "warm",
        deviceKey: "d",
        sessionClass: "goal-oriented",
        concurrency: 1,
        minRunMs: 30_000,
      }),
    )
    clock = 1_000
    await run(gate.release({ idle: true, sessionID: "warm", deviceKey: "d" }))
    await run(gate.admit({ sessionID: "cold", deviceKey: "d", sessionClass: "goal-oriented" }))
    const peer = Effect.runFork(gate.admit({ sessionID: "peer", deviceKey: "d", sessionClass: "goal-oriented" }))
    await sleep(20)
    const warm = Effect.runFork(gate.admit({ sessionID: "warm", deviceKey: "d", sessionClass: "goal-oriented" }))
    await sleep(20)
    expect((await run(gate.snapshot()))[0]!.queue).toEqual(["warm", "peer"])

    clock = 2_000
    await run(gate.release({ idle: true, sessionID: "cold", deviceKey: "d" }))
    await sleep(20)
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual(["warm"])
    await run(Fiber.interrupt(warm))
    await run(Fiber.interrupt(peer))
  })

  test("RE-PINNED: an officer that only WAITED keeps its slice and returns to the FRONT", async () => {
    let clock = 0
    const gate = make({ now: () => clock })
    await run(
      gate.admit({
        sessionID: "stale",
        deviceKey: "d",
        sessionClass: "goal-oriented",
        concurrency: 1,
        minRunMs: 30_000,
      }),
    )
    clock = 1_000
    await run(gate.release({ idle: true, sessionID: "stale", deviceKey: "d" }))
    await run(gate.admit({ sessionID: "cold", deviceKey: "d", sessionClass: "goal-oriented" }))
    const peer = Effect.runFork(gate.admit({ sessionID: "peer", deviceKey: "d", sessionClass: "goal-oriented" }))
    await sleep(20)
    clock = 40_000
    const stale = Effect.runFork(gate.admit({ sessionID: "stale", deviceKey: "d", sessionClass: "goal-oriented" }))
    await sleep(20)
    expect((await run(gate.snapshot()))[0]!.queue).toEqual(["stale", "peer"])
    await run(Fiber.interrupt(stale))
    await run(Fiber.interrupt(peer))
  })

  test("prompt processing is not charged to the officer's slice", async () => {
    let clock = 0
    const gate = make({ now: () => clock })
    await run(
      gate.admit({
        sessionID: "prefilling",
        deviceKey: "d",
        sessionClass: "goal-oriented",
        concurrency: 1,
        minRunMs: 30_000,
      }),
    )
    clock = 40_000
    await run(gate.report({ sessionID: "prefilling", deviceKey: "d", costTokens: 0, prefillMs: 35_000 }))
    const peer = Effect.runFork(gate.admit({ sessionID: "peer", deviceKey: "d", sessionClass: "goal-oriented" }))
    await sleep(20)
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual(["prefilling"])
    expect((await run(gate.snapshot()))[0]!.inFlightHoldMs["prefilling"]).toBe(25_000)
    await run(Fiber.interrupt(peer))
  })

  test("NEGATIVE CONTROL: past its CHARGE the same session falls to the back of the queue", async () => {
    let clock = 0
    const gate = make({ now: () => clock })
    await run(
      gate.admit({
        sessionID: "stale",
        deviceKey: "d",
        sessionClass: "goal-oriented",
        concurrency: 1,
        minRunMs: 30_000,
      }),
    )
    clock = 31_000
    await run(gate.release({ idle: true, sessionID: "stale", deviceKey: "d" }))
    await run(gate.admit({ sessionID: "cold", deviceKey: "d", sessionClass: "goal-oriented" }))
    const peer = Effect.runFork(gate.admit({ sessionID: "peer", deviceKey: "d", sessionClass: "goal-oriented" }))
    await sleep(20)
    clock = 40_000
    const stale = Effect.runFork(gate.admit({ sessionID: "stale", deviceKey: "d", sessionClass: "goal-oriented" }))
    await sleep(20)
    expect((await run(gate.snapshot()))[0]!.queue).toEqual(["peer", "stale"])
    await run(Fiber.interrupt(stale))
    await run(Fiber.interrupt(peer))
  })

  test("priority puts an arrive-late turn at the front of the queue", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "holder", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }))
    const plain = Effect.runFork(
      gate.admit({ sessionID: "plain", deviceKey: "d", sessionClass: "goal-oriented" }),
    )
    await sleep(20)
    const vip = Effect.runFork(
      gate.admit({ sessionID: "vip", deviceKey: "d", sessionClass: "cron", priority: 500 }),
    )
    await sleep(20)
    expect((await run(gate.snapshot()))[0]!.queue).toEqual(["vip", "plain"])
    await run(Fiber.interrupt(vip))
    await run(Fiber.interrupt(plain))
  })

  test("🔴 a substitute queues as background work: it never takes the seat from the holder", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "holder", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }))
    const queued = Effect.runFork(
      gate.admit({
        sessionID: "stand-in",
        deviceKey: "d",
        sessionClass: "interactive-focused",
        priority: 500,
        background: true,
      }),
    )
    await sleep(20)
    const [device] = await run(gate.snapshot())
    expect(device!.waiting).toEqual(["stand-in"])
    expect(device!.queue).toEqual(["stand-in"])
    expect(device!.inFlightBatch).toEqual(["holder"])
    expect(device!.inFlightInteractive).toEqual([])
    await run(Fiber.interrupt(queued))
  })

  test("a background turn takes the seat the moment it is genuinely free", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "holder", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }))
    const queued = Effect.runFork(
      gate.admit({ sessionID: "stand-in", deviceKey: "d", sessionClass: "goal-oriented", background: true }),
    )
    await sleep(20)
    expect((await run(gate.snapshot()))[0]!.waiting).toEqual(["stand-in"])
    await run(gate.release({ idle: true, sessionID: "holder", deviceKey: "d" }))
    await run(Fiber.await(queued))
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual(["stand-in"])
  })

  test("inFlightHoldMs reports the seconds left in the slice, and is empty with no slice", async () => {
    let clock = 100_000
    const gate = make({ now: () => clock })
    await run(
      gate.admit({
        sessionID: "kept",
        deviceKey: "d",
        sessionClass: "goal-oriented",
        concurrency: 1,
        minRunMs: 30_000,
      }),
    )
    expect((await run(gate.snapshot()))[0]!.inFlightHoldMs).toEqual({ kept: 30_000 })
    clock = 118_000
    expect((await run(gate.snapshot()))[0]!.inFlightHoldMs).toEqual({ kept: 12_000 })
    clock = 200_000
    expect((await run(gate.snapshot()))[0]!.inFlightHoldMs).toEqual({ kept: 0 })

    const undeclared = make({ now: () => clock })
    await run(undeclared.admit({ sessionID: "x", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }))
    expect((await run(undeclared.snapshot()))[0]!.inFlightHoldMs).toEqual({ x: DEFAULT_MIN_RUN_MS })

    const never = make({ now: () => clock })
    await run(
      never.admit({ sessionID: "x", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 0 }),
    )
    expect((await run(never.snapshot()))[0]!.inFlightHoldMs).toEqual({})
  })

  test("🔴 a mid-turn release KEEPS the seat and keeps the slice counting", async () => {
    let clock = 1_000_000
    const gate = make({ now: () => clock })
    await run(
      gate.admit({
        sessionID: "tool",
        deviceKey: "d",
        sessionClass: "goal-oriented",
        concurrency: 1,
        minRunMs: 60_000,
      }),
    )
    clock = 1_012_000
    await run(gate.release({ sessionID: "tool", deviceKey: "d", midTurn: true }))

    const [afterRelease] = await run(gate.snapshot())
    expect(afterRelease!.inFlightBatch).toEqual(["tool"])
    expect(afterRelease!.inFlightMidTurn).toEqual([])
    expect(afterRelease!.inFlightHoldMs).toEqual({ tool: 48_000 })

    clock = 1_022_000
    expect((await run(gate.snapshot()))[0]!.inFlightHoldMs).toEqual({ tool: 38_000 })

    const peer = Effect.runFork(
      gate.admit({ sessionID: "peer", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }),
    )
    await sleep(30)
    const [contended] = await run(gate.snapshot())
    expect(contended!.inFlightBatch).toEqual(["tool"])
    expect(contended!.waiting).toEqual(["peer"])

    clock = 1_032_000
    await run(gate.admit({ sessionID: "tool", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }))
    const [returned] = await run(gate.snapshot())
    expect(returned!.inFlightBatch).toEqual(["tool"])
    expect(returned!.inFlightMidTurn).toEqual([])
    await run(Fiber.interrupt(peer))
    expect(returned!.inFlightHoldMs.tool).toBe(28_000)
  })

  test("a live concurrency increase opens capacity on the next admission", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "b1", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }))
    await run(gate.admit({ sessionID: "b2", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 2 }))
    const [device] = await run(gate.snapshot())
    expect(device!.concurrency).toBe(2)
    expect(device!.inFlightBatch).toEqual(["b1", "b2"])
  })

  test("a saved lower cap revokes excess generations immediately and stale admissions cannot widen it", async () => {
    const gate = make()
    for (const sessionID of ["first", "second", "third"])
      await run(gate.admit({ sessionID, deviceKey: "d", sessionClass: "goal-oriented", concurrency: 3 }))
    const revokedSecond = Effect.runFork(gate.awaitRevocation({ sessionID: "second", deviceKey: "d" }))
    const revokedThird = Effect.runFork(gate.awaitRevocation({ sessionID: "third", deviceKey: "d" }))
    await run(gate.syncDevices({ d: { concurrency: 1 } }))
    await run(Fiber.join(revokedSecond))
    await run(Fiber.join(revokedThird))
    expect((await run(gate.snapshot()))[0]!.concurrency).toBe(1)
    await run(gate.release({ idle: true, sessionID: "third", deviceKey: "d" }))
    await run(gate.release({ idle: true, sessionID: "second", deviceKey: "d" }))
    const waiting = Effect.runFork(
      gate.admit({ sessionID: "stale", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 3 }),
    )
    await sleep(20)
    expect((await run(gate.snapshot()))[0]!.waiting).toEqual(["stale"])
    await run(gate.release({ idle: true, sessionID: "first", deviceKey: "d" }))
    await run(Fiber.join(waiting))
  })

  test("a raised cap admits an existing waiter before the request that carried the edit", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "b1", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }))
    let oldAdmitted = false
    const old = Effect.runFork(
      gate
        .admit({ sessionID: "old", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 })
        .pipe(Effect.map(() => (oldAdmitted = true))),
    )
    await sleep(20)

    let newAdmitted = false
    const newcomer = Effect.runFork(
      gate
        .admit({ sessionID: "new", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 2 })
        .pipe(Effect.map(() => (newAdmitted = true))),
    )
    await sleep(20)
    expect(oldAdmitted).toBe(true)
    expect(newAdmitted).toBe(false)
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual(["b1", "old"])

    await run(gate.release({ idle: true, sessionID: "b1", deviceKey: "d" }))
    await run(Fiber.await(old))
    await run(Fiber.await(newcomer))
    expect(newAdmitted).toBe(true)
  })

  test("foreground takes a newly opened slot before an older background waiter", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "running", deviceKey: "d", sessionClass: "sub-agent", concurrency: 1 }))
    const old = Effect.runFork(
      gate.admit({ sessionID: "old", deviceKey: "d", sessionClass: "sub-agent", concurrency: 1 }),
    )
    await sleep(20)

    await run(gate.admit({ sessionID: "ui", deviceKey: "d", sessionClass: "interactive-focused", concurrency: 2 }))
    const [device] = await run(gate.snapshot())
    expect(device!.inFlightInteractive).toEqual(["ui"])
    expect(device!.inFlightBatch).toEqual(["running"])
    expect(device!.waiting).toEqual(["old"])
    await run(Fiber.interrupt(old))
  })

  test("interrupting a waiting admit removes the waiter", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "ui", deviceKey: "d", sessionClass: "interactive-focused" }))
    const fiber = Effect.runFork(gate.admit({ sessionID: "bg", deviceKey: "d", sessionClass: "cron" }))
    await sleep(20)
    await run(Fiber.interrupt(fiber))
    const [device] = await run(gate.snapshot())
    expect(device!.waiting).toEqual([])
    expect(device!.queue).toEqual([])
  })

  test("evict interrupts a waiting admission; ordinary release still admits the next waiter", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "ui", deviceKey: "d", sessionClass: "interactive-focused" }))
    const evicted = Effect.runFork(gate.admit({ sessionID: "evicted", deviceKey: "d", sessionClass: "cron" }))
    const survivor = Effect.runFork(gate.admit({ sessionID: "survivor", deviceKey: "d", sessionClass: "cron" }))
    await sleep(20)
    await run(gate.evict("evicted"))

    const evictedExit = await run(Fiber.await(evicted))
    expect(Exit.isFailure(evictedExit)).toBe(true)
    expect(Exit.hasInterrupts(evictedExit)).toBe(true)
    const [device] = await run(gate.snapshot())
    expect(device!.waiting).toEqual(["survivor"])

    await run(gate.release({ idle: true, sessionID: "ui", deviceKey: "d" }))
    const survivorExit = await run(Fiber.await(survivor))
    expect(Exit.isSuccess(survivorExit)).toBe(true)
    const [afterRelease] = await run(gate.snapshot())
    expect(afterRelease!.inFlightBatch).toEqual(["survivor"])
  })

  test("kill switch: NOVACLAW_DISABLE_SCHEDULER admits everything immediately", async () => {
    process.env.NOVACLAW_DISABLE_SCHEDULER = "1"
    const gate = make()
    for (let i = 0; i < 10; i++)
      await run(gate.admit({ sessionID: `b${i}`, deviceKey: "d", sessionClass: "goal-oriented" }))
    const devices = await run(gate.snapshot())
    expect(devices.length).toBe(0)
  })

  test("devices are independent", async () => {
    const gate = make()
    await run(gate.admit({ sessionID: "ui", deviceKey: "spark", sessionClass: "interactive-focused" }))
    await run(gate.admit({ sessionID: "bg", deviceKey: "other", sessionClass: "goal-oriented" }))
    const devices = await run(gate.snapshot())
    expect(devices.length).toBe(2)
  })
})

describe("in-turn work runs on the officer's own seat", () => {
  const own = (sessionID: string, concurrency = 1) =>
    ({ sessionID, deviceKey: "d", sessionClass: "goal-oriented", concurrency }) as const

  test("work for an officer that already holds its seat runs at once", async () => {
    const gate = make()
    expect(await run(gate.admit(own("mine")))).toBe("granted")
    expect(await run(gate.admit(own("mine")))).toBe("held")
    let ran = false
    await run(
      onSeat(
        gate,
        own("mine"),
        Effect.sync(() => {
          ran = true
        }),
        { after: "idle" },
      ),
    )
    expect(ran).toBe(true)
  })

  test("🔴 in-turn work never gives away the seat the officer already held", async () => {
    const gate = make()
    await run(gate.admit(own("mine")))
    await run(gate.release({ ...own("mine"), midTurn: true }))
    const peer = Effect.runFork(gate.admit(own("peer")))
    await sleep(10)
    await run(onSeat(gate, own("mine"), Effect.void, { after: "idle" }))
    await sleep(10)
    const [device] = await run(gate.snapshot())
    expect(device!.inFlightBatch).toEqual(["mine"])
    expect(device!.waiting).toEqual(["peer"])
    expect(peer.pollUnsafe()).toBeUndefined()
    await run(Fiber.interrupt(peer))
  })

  test("🔴 an officer mid-turn compacts at once while the focused agent is generating", async () => {
    const gate = make()
    await run(gate.admit(own("mine", 2)))
    await run(gate.release({ ...own("mine", 2), midTurn: true }))
    await run(gate.admit({ sessionID: "ui", deviceKey: "d", sessionClass: "interactive-focused", concurrency: 2 }))
    const result = await run(onSeat(gate, own("mine", 2), Effect.succeed("summary"), { after: "mid-turn" }).pipe(Effect.timeout(500), Effect.orDie))
    expect(result).toBe("summary")
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual(["mine"])
  })

  test("a seat taken for the work is kept mid-turn, or handed back when the turn is over", async () => {
    const gate = make()
    await run(onSeat(gate, own("kept"), Effect.void, { after: "mid-turn" }))
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual(["kept"])
    await run(gate.release({ ...own("kept"), idle: true }))

    await run(onSeat(gate, own("done"), Effect.void, { after: "idle" }))
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual([])
  })

  test("a failure in the work still hands back the seat it took", async () => {
    const gate = make()
    const exit = await run(Effect.exit(onSeat(gate, own("mine"), Effect.fail("boom"), { after: "idle" })))
    expect(Exit.isFailure(exit)).toBe(true)
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual([])
  })

  test("🔴 Stop reaches an officer queued for its seat: the wait ends and the place in line is gone", async () => {
    const gate = make()
    await run(gate.admit(own("holder")))
    let ran = false
    const queued = Effect.runFork(
      onSeat(
        gate,
        own("mine"),
        Effect.sync(() => {
          ran = true
        }),
        { after: "mid-turn" },
      ),
    )
    await sleep(10)
    expect((await run(gate.snapshot()))[0]!.waiting).toEqual(["mine"])
    await run(Fiber.interrupt(queued).pipe(Effect.timeout(500), Effect.orDie))
    expect((await run(gate.snapshot()))[0]!.waiting).toEqual([])
    await run(gate.release({ ...own("holder"), idle: true }))
    await sleep(10)
    expect(ran).toBe(false)
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual([])
  })

  test("🔴 a bounded wait gives up its place in line and takes the fallback", async () => {
    const gate = make()
    await run(gate.admit(own("holder")))
    const result = await run(
      onSeat(gate, own("mine"), Effect.succeed("summary"), {
        after: "mid-turn",
        wait: { ms: 30, onTimeout: Effect.succeed("deterministic") },
      }),
    )
    expect(result).toBe("deterministic")
    const [device] = await run(gate.snapshot())
    expect(device!.waiting).toEqual([])
    expect(device!.inFlightBatch).toEqual(["holder"])
  })

  test("an ordinary officer arriving while a label holds the seat waits its turn, not forever", async () => {
    const gate = make()
    await run(
      gate.admit({
        sessionID: "label-as-holder",
        deviceKey: "d",
        sessionClass: "cron",
        concurrency: 1,
        minRunMs: 60,
      }),
    )
    const officer = Effect.runFork(
      gate.admit({ sessionID: "officer", deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1 }),
    )
    await sleep(20)
    expect((await run(gate.snapshot()))[0]!.waiting).toEqual(["officer"])
    expect(await run(Fiber.join(Effect.runFork(gate.awaitRevocation({ sessionID: "label-as-holder", deviceKey: "d" }))))).toBe(
      true,
    )
    await run(gate.release({ idle: true, sessionID: "label-as-holder", deviceKey: "d" }))
    await run(Fiber.await(officer))
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual(["officer"])
  })

  test("🔴 a TUNING-ONLY device row does not pin the device to MAX_BATCH", async () => {
    const gate = make()
    await run(gate.syncDevices({ "p/m": { minRunMs: 1_000 } } as never))
    await run(gate.admit({ sessionID: "officer", deviceKey: "p/m", sessionClass: "goal-oriented", concurrency: 1 }))
    expect((await run(gate.snapshot()))[0]!.concurrency).toBe(1)

    await run(gate.syncDevices({ "p/m": { concurrency: 2, minRunMs: 1_000 } } as never))
    expect((await run(gate.snapshot()))[0]!.concurrency).toBe(2)
  })
})


describe("a seat outlives the worker that lost it", () => {
  const admitInput = (sessionID: string) =>
    ({ sessionID, deviceKey: "d", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 3_600_000 }) as const

  test("a retained seat admits the successor at once and keeps its slice, while the queued peer waits", async () => {
    let clock = 0
    const gate = make({ now: () => clock })
    await run(gate.admit(admitInput("lost")))
    const peer = Effect.runFork(gate.admit(admitInput("peer")))
    await sleep(10)
    clock = 20 * 60_000
    await run(gate.retain("lost"))
    const [afterLoss] = await run(gate.snapshot())
    expect(afterLoss!.inFlightBatch).toEqual(["lost"])
    expect(afterLoss!.waiting).toEqual(["peer"])

    const successor = Effect.runFork(gate.admit(admitInput("lost")))
    await sleep(10)
    expect(successor.pollUnsafe()).toBeDefined()
    const [resumed] = await run(gate.snapshot())
    expect(resumed!.inFlightBatch).toEqual(["lost"])
    expect(resumed!.inFlightHoldMs["lost"]).toBe(40 * 60_000)
    expect(peer.pollUnsafe()).toBeUndefined()

    await run(gate.evict("lost"))
    await sleep(10)
    expect(peer.pollUnsafe()).toBeDefined()
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual(["peer"])
  })

  test("retention hands back what was the dead worker's own queue place", async () => {
    const gate = make()
    await run(gate.admit(admitInput("holder")))
    const waiting = Effect.runFork(gate.admit(admitInput("waiting")))
    await sleep(10)
    await run(gate.retain("waiting"))
    const exit = await run(Fiber.await(waiting))
    expect(Exit.hasInterrupts(exit)).toBe(true)
    expect((await run(gate.snapshot()))[0]!.waiting).toEqual([])
  })

  test("a seat already lost to its slice leaves no stale revocation for the successor to read", async () => {
    let clock = 0
    const gate = make({ now: () => clock })
    await run(gate.admit({ ...admitInput("lost"), minRunMs: 300 }))
    const peer = Effect.runFork(gate.admit({ ...admitInput("peer"), minRunMs: 300 }))
    await sleep(10)
    clock = 5_000
    await sleep(450)
    expect((await run(gate.snapshot()))[0]!.inFlightBatch).toEqual(["peer"])
    await run(gate.retain("lost"))
    const successor = Effect.runFork(gate.admit({ ...admitInput("lost"), minRunMs: 300 }))
    await sleep(10)
    const revoked = Effect.runFork(gate.awaitRevocation({ sessionID: "lost", deviceKey: "d" }))
    await sleep(10)
    expect(revoked.pollUnsafe()).toBeUndefined()
    await run(Fiber.interrupt(revoked))
    await run(Fiber.interrupt(successor))
    await run(Fiber.interrupt(peer))
  })
})
