import { expect, test } from "bun:test"
import { Effect, Exit, Fiber } from "effect"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SessionWorkerDeviceBridge } from "./device-bridge"

const lease = {
  sessionID: SessionSchema.ID.make("ses_worker_device"),
  attemptID: "exe_worker_device",
  generation: 3,
  ownerID: "host",
}
const request = (
  type:
    | "device-admit"
    | "device-release"
    | "device-await-revocation"
    | "device-slice-held"
    | "device-refresh"
    | "device-report"
    | "device-maintenance-admit"
    | "device-maintenance-release"
    | "device-maintenance-await-preemption",
  extra: Record<string, unknown> = {},
) =>
  ({
    version: 1,
    type,
    sessionID: lease.sessionID,
    attemptID: lease.attemptID,
    generation: lease.generation,
    requestID: `rpc_${type}`,
    deviceKey: "provider/model",
    ...extra,
  }) as SessionWorkerDeviceBridge.Request

test("worker device admission remains globally visible and exit reclaim frees it", async () => {
  const scheduler = SessionScheduler.make()
  const admitted = await Effect.runPromise(
    SessionWorkerDeviceBridge.handle({
      scheduler,
      lease,
      message: request("device-admit", { sessionClass: "interactive" }),
      focused: true,
    }),
  )
  expect(admitted.type).toBe("device-admitted")
  expect((await Effect.runPromise(scheduler.snapshot()))[0]?.inFlightInteractive).toEqual([lease.sessionID])
  await Effect.runPromise(SessionWorkerDeviceBridge.reclaim(scheduler, lease, { type: "settled" }))
  expect((await Effect.runPromise(scheduler.snapshot()))[0]?.inFlightInteractive).toEqual([])
})

test("the host tells the worker whether the seat was newly granted or already held", async () => {
  const scheduler = SessionScheduler.make()
  const admit = () =>
    Effect.runPromise(
      SessionWorkerDeviceBridge.handle({ scheduler, lease, message: request("device-admit", { sessionClass: "goal-oriented" }) }),
    )
  expect(await admit()).toMatchObject({ type: "device-admitted", admission: "granted" })
  expect(await admit()).toMatchObject({ type: "device-admitted", admission: "held" })
})

test("a worker's idle release crosses the hop and hands the seat back; a plain one keeps it", async () => {
  const scheduler = SessionScheduler.make()
  const admit = () =>
    Effect.runPromise(
      SessionWorkerDeviceBridge.handle({ scheduler, lease, message: request("device-admit", { sessionClass: "goal-oriented" }) }),
    )
  const holders = async () => (await Effect.runPromise(scheduler.snapshot()))[0]?.inFlightBatch
  await admit()
  await Effect.runPromise(SessionWorkerDeviceBridge.handle({ scheduler, lease, message: request("device-release", { midTurn: true }) }))
  expect(await holders()).toEqual([lease.sessionID])
  await Effect.runPromise(SessionWorkerDeviceBridge.handle({ scheduler, lease, message: request("device-release") }))
  expect(await holders()).toEqual([lease.sessionID])
  await Effect.runPromise(SessionWorkerDeviceBridge.handle({ scheduler, lease, message: request("device-release", { idle: true }) }))
  expect(await holders()).toEqual([])
})

test("🔴 a worker cannot claim the foreground lane for a substituted turn", async () => {
  const scheduler = SessionScheduler.make()
  await Effect.runPromise(
    SessionWorkerDeviceBridge.handle({
      scheduler,
      lease,
      message: request("device-admit", { sessionClass: "interactive-focused", priority: 900, background: true }),
      focused: true,
    }),
  )
  const [device] = await Effect.runPromise(scheduler.snapshot())
  expect(device!.inFlightBatch).toEqual([lease.sessionID])
  expect(device!.inFlightInteractive).toEqual([])
})

test("host scheduler receives the device's declared capacity and locality", async () => {
  const scheduler = SessionScheduler.make()
  await Effect.runPromise(
    SessionWorkerDeviceBridge.handle({
      scheduler,
      lease,
      message: request("device-admit", {
        sessionClass: "goal-oriented",
        concurrency: 5,
        locality: "local",
      }),
    }),
  )
  expect((await Effect.runPromise(scheduler.snapshot()))[0]).toMatchObject({ concurrency: 5, locality: "local" })
})

test("a lowered capacity revokes no worker holder: a promised slice is never taken by a config write", async () => {
  const scheduler = SessionScheduler.make()
  await Effect.runPromise(scheduler.admit({ sessionID: "first", deviceKey: "provider/model", sessionClass: "goal-oriented", concurrency: 2 }))
  await Effect.runPromise(SessionWorkerDeviceBridge.handle({
    scheduler,
    lease,
    message: request("device-admit", { sessionClass: "goal-oriented", concurrency: 2 }),
  }))
  const revocation = Effect.runFork(SessionWorkerDeviceBridge.handle({
    scheduler,
    lease,
    message: request("device-await-revocation"),
  }))
  await Effect.runPromise(scheduler.syncDevices({ "provider/model": { concurrency: 1 } }))
  expect(await Effect.runPromise(Fiber.join(revocation))).toMatchObject({ type: "device-revoked", revoked: false })
})

test("a worker settings write asks the host scheduler to re-read its own committed store", async () => {
  let refreshes = 0
  const scheduler = {
    ...SessionScheduler.make(),
    refreshDevices: () => Effect.sync(() => { refreshes++ }),
  }
  const reply = await Effect.runPromise(SessionWorkerDeviceBridge.handle({
    scheduler,
    lease,
    message: request("device-refresh"),
  }))
  expect(reply.type).toBe("device-refreshed")
  expect(refreshes).toBe(1)
})

test("release/report are host-owned and invalid or stale requests fail closed", async () => {
  const scheduler = SessionScheduler.make()
  expect(
    (
      await Effect.runPromise(
        SessionWorkerDeviceBridge.handle({
          scheduler,
          lease,
          message: request("device-report", { costTokens: -1 }),
        }),
      )
    ).type,
  ).toBe("device-rejected")
  expect(
    (
      await Effect.runPromise(
        SessionWorkerDeviceBridge.handle({
          scheduler,
          lease,
          message: { ...request("device-release"), generation: lease.generation - 1 },
        }),
      )
    ).type,
  ).toBe("device-rejected")
})

test("evicting a queued worker admission produces no admitted reply", async () => {
  const scheduler = SessionScheduler.make()
  await Effect.runPromise(
    scheduler.admit({ sessionID: "ses_blocker", deviceKey: "provider/model", sessionClass: "interactive-focused" }),
  )
  let reply: SessionWorkerDeviceBridge.Reply | undefined
  const pending = Effect.runFork(
    SessionWorkerDeviceBridge.handle({
      scheduler,
      lease,
      message: request("device-admit", { sessionClass: "goal-oriented" }),
    }).pipe(
      Effect.tap((value) =>
        Effect.sync(() => {
          reply = value
        }),
      ),
    ),
  )
  await Bun.sleep(20)

  await Effect.runPromise(scheduler.evict(lease.sessionID))

  const exit = await Effect.runPromise(Fiber.await(pending))
  expect(Exit.isFailure(exit)).toBe(true)
  expect(Exit.hasInterrupts(exit)).toBe(true)
  expect(reply).toBeUndefined()
  expect((await Effect.runPromise(scheduler.snapshot()))[0]?.waiting).toEqual([])
})

test("a worker's prompt-processing credit pushes the officer's own deadline out", async () => {
  const scheduler = SessionScheduler.make()
  await Effect.runPromise(
    scheduler.admit({
      sessionID: lease.sessionID,
      deviceKey: "provider/model",
      sessionClass: "goal-oriented",
      concurrency: 1,
      minRunMs: 600_000,
    }),
  )
  const before = (await Effect.runPromise(scheduler.snapshot()))[0]!.inFlightHoldMs[lease.sessionID]!
  const reported = await Effect.runPromise(
    SessionWorkerDeviceBridge.handle({
      scheduler,
      lease,
      message: request("device-report", { costTokens: 900, prefillMs: 60_000 }),
    }),
  )
  expect(reported.type).toBe("device-reported")
  const after = (await Effect.runPromise(scheduler.snapshot()))[0]!.inFlightHoldMs[lease.sessionID]!
  expect(after - before).toBeGreaterThan(55_000)
})

test("an officer's own slice and the slice query both cross the hop", async () => {
  let clock = 0
  const scheduler = SessionScheduler.make({ now: () => clock })
  const sliceHeld = async () => {
    const reply = await Effect.runPromise(
      SessionWorkerDeviceBridge.handle({ scheduler, lease, message: request("device-slice-held") }),
    )
    expect(reply.type).toBe("device-slice-held-result")
    return (reply as Extract<SessionWorkerDeviceBridge.Reply, { type: "device-slice-held-result" }>).held
  }
  expect(await sliceHeld()).toBe(false)
  await Effect.runPromise(
    SessionWorkerDeviceBridge.handle({
      scheduler,
      lease,
      message: request("device-admit", { sessionClass: "goal-oriented", concurrency: 1, minRunMs: 3_600_000, sliceMs: 600_000 }),
    }),
  )
  expect(await sliceHeld()).toBe(true)
  clock = 700_000
  await Effect.runPromise(SessionWorkerDeviceBridge.handle({ scheduler, lease, message: request("device-release", { idle: true }) }))
  expect(await sliceHeld()).toBe(false)
})

test("a worker that leaves the line before its seat comes frees its place and is never admitted", async () => {
  const scheduler = SessionScheduler.make()
  await Effect.runPromise(
    scheduler.admit({ sessionID: "ses_blocker", deviceKey: "provider/model", sessionClass: "goal-oriented", concurrency: 1 }),
  )
  let reply: SessionWorkerDeviceBridge.Reply | undefined
  const pending = Effect.runFork(
    SessionWorkerDeviceBridge.handle({ scheduler, lease, message: request("device-admit", { sessionClass: "goal-oriented" }) }).pipe(
      Effect.tap((value) =>
        Effect.sync(() => {
          reply = value
        }),
      ),
    ),
  )
  await Bun.sleep(20)
  expect((await Effect.runPromise(scheduler.snapshot()))[0]?.waiting).toEqual([lease.sessionID])
  await Effect.runPromise(SessionWorkerDeviceBridge.handle({ scheduler, lease, message: request("device-release", { idle: true }) }))
  const exit = await Effect.runPromise(Fiber.await(pending))
  expect(Exit.hasInterrupts(exit)).toBe(true)
  expect(reply).toBeUndefined()
  await Effect.runPromise(scheduler.release({ sessionID: "ses_blocker", deviceKey: "provider/model", idle: true }))
  const device = (await Effect.runPromise(scheduler.snapshot()))[0]
  expect(device?.waiting).toEqual([])
  expect(device?.inFlightBatch).toEqual([])
})

test("a worker lost to process loss keeps its seat for its successor; a settled one hands it on", async () => {
  const losses = [
    {
      type: "heartbeat-timeout",
      silenceMs: 61_000,
      limitMs: 60_000,
      lastHeard: "publish-event",
      lastHeardAgoMs: 61_000,
      worstBeatGapMs: 1_000,
      loopSilent: true,
    },
    { type: "interrupted" },
    { type: "exited", code: 3 },
  ] as const
  for (const loss of losses) {
    const scheduler = SessionScheduler.make()
    const admit = (sessionID: string) =>
      scheduler.admit({ sessionID, deviceKey: "provider/model", sessionClass: "goal-oriented", concurrency: 1 })
    await Effect.runPromise(
      SessionWorkerDeviceBridge.handle({ scheduler, lease, message: request("device-admit", { sessionClass: "goal-oriented", concurrency: 1 }) }),
    )
    const peer = Effect.runFork(admit("ses_peer"))
    await Bun.sleep(10)

    await Effect.runPromise(SessionWorkerDeviceBridge.reclaim(scheduler, lease, loss))
    await Bun.sleep(10)
    expect(peer.pollUnsafe()).toBeUndefined()
    const successor = { ...lease, attemptID: "exe_successor", generation: lease.generation + 1 }
    const resumed = await Effect.runPromise(
      SessionWorkerDeviceBridge.handle({
        scheduler,
        lease: successor,
        message: { ...request("device-admit", { sessionClass: "goal-oriented", concurrency: 1 }), attemptID: successor.attemptID, generation: successor.generation },
      }).pipe(Effect.timeout(50), Effect.option),
    )
    expect(resumed._tag).toBe("Some")
    expect((await Effect.runPromise(scheduler.snapshot()))[0]!.inFlightBatch).toEqual([lease.sessionID])

    await Effect.runPromise(SessionWorkerDeviceBridge.reclaim(scheduler, successor, { type: "settled" }))
    await Bun.sleep(10)
    expect(peer.pollUnsafe()).toBeDefined()
    expect((await Effect.runPromise(scheduler.snapshot()))[0]!.inFlightBatch).toEqual(["ses_peer"])
  }
})
