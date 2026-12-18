import { expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import os from "node:os"
import { Readable } from "node:stream"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { EventV2 } from "@novaclaw/core/event"
import { Effect } from "effect"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { SessionWorkerDeviceBridge } from "./device-bridge"
import { Access } from "@novaclaw/core/access"
import { SessionWorkerInteractionBridge } from "./interaction-bridge"
import { SessionWorkerExecutionBridge } from "./execution-bridge"
import type { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { activeWorkerCount, readLines, spawn, REJECTION_REPLY } from "./supervisor"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import { SessionWorkerFraming } from "./protocol-framing"

test("worker line framing decodes split UTF-8 once per complete line", async () => {
  const lines: string[] = []
  await readLines(
    Readable.from([
      Buffer.from("first\r"),
      Buffer.from("\nsecond "),
      Buffer.from([0xc3]),
      Buffer.from([0xa9, 0x0a]),
      Buffer.from("tail"),
    ]),
    (line) => lines.push(line),
  )
  expect(lines).toEqual(["first", "second é", "tail"])
})

test("worker framing rejects an oversized physical frame before delivery", async () => {
  const chunk = Buffer.alloc(SessionWorkerFraming.MAX_FRAME_BYTES + 1)
  await expect(readLines(Readable.from([chunk]), () => undefined)).rejects.toThrow(
    "worker transport frame exceeds limit",
  )
})

test("worker framing carries the base64 result of the image that exposed the recovery loop", async () => {
  const message = {
    version: SessionWorkerProtocol.VERSION,
    type: "publish-event" as const,
    sessionID: lease.sessionID,
    attemptID: lease.attemptID,
    generation: lease.generation,
    requestID: "rpc_image",
    eventType: "session.next.tool.success",
    data: { content: Buffer.alloc(1_242_717, 0xa5).toString("base64") },
  }
  const logical = SessionWorkerProtocol.encodeLine(message)
  expect(SessionWorkerProtocol.byteLength(logical)).toBeGreaterThan(SessionWorkerFraming.MAX_FRAME_BYTES)
  const wire = SessionWorkerFraming.encode(logical)
  const decoded: string[] = []
  await readLines(Readable.from([Buffer.from(wire)]), (line) => decoded.push(line))
  expect(decoded).toEqual([logical.trimEnd()])
  expect(SessionWorkerProtocol.decodeWorkerLine(decoded[0]!)).toEqual({ ok: true, message })
})

const fixture = path.resolve(import.meta.dir, "../../test/fixtures/session-worker.ts")
const entrypointFixture = path.resolve(import.meta.dir, "../../test/fixtures/session-worker-entrypoint.ts")
const lease = {
  sessionID: SessionSchema.ID.make("ses_worker_supervisor"),
  attemptID: "exe_worker_supervisor",
  generation: 1,
  ownerID: "host-test",
}

const run = (mode: string) =>
  spawn({
    command: [process.execPath, fixture, mode],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 350,
    interruptGraceMs: 100,
  })

test("a real worker settles through the fenced lifecycle protocol", async () => {
  const worker = run("settle")
  expect(await worker.result).toEqual({ type: "settled" })
})

test("a heartbeat receipt write failure cannot terminate useful work", async () => {
  const worker = spawn({
    command: [process.execPath, fixture, "settle"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    onHeartbeat: async () => {
      throw new Error("database briefly busy")
    },
  })
  expect(await worker.result).toEqual({ type: "settled" })
})

test("a worker that never becomes ready is killed at the startup deadline", async () => {
  const worker = run("unready")
  expect(await worker.result).toEqual({ type: "start-timeout" })
}, 15_000)

test("a silent live worker is tree-killed when its host-side liveness deadline expires", async () => {
  const worker = run("silent")
  expect(await worker.result).toMatchObject({ type: "heartbeat-timeout", limitMs: 350 })
  expect(activeWorkerCount()).toBe(0)
})

test("a stale worker identity is rejected and tree-killed", async () => {
  const worker = run("stale")
  expect(await worker.result).toEqual({ type: "stale-message" })
})

test("structured worker failure survives the process boundary", async () => {
  const worker = run("fail")
  expect(await worker.result).toEqual({
    type: "failed",
    classification: "fixture-failure",
    detail: "deliberate",
  })
})

test("an untyped worker defect is contained as a protocol error", async () => {
  expect(await run("defect").result).toEqual({ type: "protocol-error", detail: "worker message is not valid JSON" })
})

test("a throwing publish handler reaches the WORKER as a typed rejection, carrying the cause", async () => {
  const worker = spawn({
    command: [process.execPath, fixture, "publish-rejected"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 4_000,
    onPublishEvent: async () => {
      throw new Error("Failed to execute statement")
    },
  })
  expect(await worker.result).toEqual({
    type: "failed",
    classification: "publish-rejected",
    detail: "Failed to execute statement",
  })
})

test("every RPC answers what a rejection looks like — or is recorded as unable to answer", () => {
  expect(REJECTION_REPLY["publish-event"]).toBe("event-rejected")
  expect(REJECTION_REPLY["device-admit"]).toBe("device-rejected")
  expect(new Set(Object.values(REJECTION_REPLY))).toEqual(
    new Set(["event-rejected", "device-rejected", "named-failure"]),
  )
})

test("ordinary exits and OS signals retain distinct diagnostics", async () => {
  expect(await run("crash").result).toEqual({ type: "exited", code: 42 })
  expect(await run("signal").result).toEqual(
    process.platform === "win32" ? { type: "exited", code: 1 } : { type: "signaled", signal: "SIGTERM" },
  )
})

test("a late event from an obsolete attempt is fenced", async () => {
  expect(await run("late-stale").result).toEqual({ type: "stale-message" })
})

test("explicit interrupt has a bounded grace period", async () => {
  const worker = run("silent")
  expect(await worker.interrupt()).toEqual({ type: "interrupted" })
})

test("stopping one command leaves the worker alive to settle its drain", async () => {
  let ready!: () => void
  const becameReady = new Promise<void>((resolve) => (ready = resolve))
  const worker = spawn({
    command: [process.execPath, entrypointFixture, "command-stop"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    onMessage: (message) => {
      if (message.type === "ready") ready()
    },
  })
  await becameReady
  worker.send({
    version: SessionWorkerProtocol.VERSION,
    sessionID: lease.sessionID,
    attemptID: lease.attemptID,
    generation: lease.generation,
    type: "stop-command",
    commandID: "job_fixture",
    reason: "Enough output",
  })
  expect(await worker.result).toEqual({ type: "settled" })
})

test("a config change crosses the pipe both ways: a worker's write reaches the host, the host's reaches the worker", async () => {
  const heard: (readonly string[])[] = []
  const worker = spawn({
    command: [process.execPath, entrypointFixture, "config-changed"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    onConfigChanged: (domains) => {
      heard.push(domains)
      worker.send({
        version: SessionWorkerProtocol.VERSION,
        sessionID: lease.sessionID,
        attemptID: lease.attemptID,
        generation: lease.generation,
        type: "config-changed",
        domains: ["catalog"],
      })
    },
  })
  expect(await worker.result).toEqual({ type: "settled" })
  expect(heard).toEqual([["agents"]])
})

test("event RPCs are acknowledged in request order", async () => {
  const handled: string[] = []
  let sequence = 0
  const worker = spawn({
    command: [process.execPath, fixture, "publish"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    onPublishEvent: async (message) => {
      if (message.requestID === "rpc_1") await Bun.sleep(30)
      handled.push(message.requestID)
      return {
        version: 1,
        type: "event-published",
        sessionID: message.sessionID,
        attemptID: message.attemptID,
        generation: message.generation,
        requestID: message.requestID,
        eventID: EventV2.ID.create(),
        durable: { aggregateID: message.sessionID, seq: sequence++, version: 1 },
      }
    },
  })
  expect(await worker.result).toEqual({ type: "settled" })
  expect(handled).toEqual(["rpc_1", "rpc_2"])
})

test("device admission/report/release stay host-owned and exit reclaims the session", async () => {
  const scheduler = SessionScheduler.make()
  const handled: string[] = []
  const worker = spawn({
    command: [process.execPath, fixture, "device"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    onDeviceRequest: (message) => {
      handled.push(message.type)
      return Effect.runPromise(SessionWorkerDeviceBridge.handle({ scheduler, lease, message }))
    },
    onExit: (outcome) => Effect.runPromise(SessionWorkerDeviceBridge.reclaim(scheduler, lease, outcome)),
  })
  expect(await worker.result).toEqual({ type: "settled" })
  expect(handled).toEqual(["device-admit", "device-report", "device-release"])
  expect((await Effect.runPromise(scheduler.snapshot()))[0]?.inFlightInteractive).toEqual([])
})

test("a pending revocation wait cannot block the generation release that answers it", async () => {
  const scheduler = SessionScheduler.make()
  const handled: string[] = []
  const worker = spawn({
    command: [process.execPath, fixture, "device-wait-overlap"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    onDeviceRequest: (message, signal) => {
      handled.push(message.type)
      return Effect.runPromise(SessionWorkerDeviceBridge.handle({ scheduler, lease, message }), { signal })
    },
    onExit: (outcome) => Effect.runPromise(SessionWorkerDeviceBridge.reclaim(scheduler, lease, outcome)),
  })

  expect(await worker.result).toEqual({ type: "settled" })
  expect(handled).toEqual(["device-admit", "device-await-revocation", "device-release"])
  expect((await Effect.runPromise(scheduler.snapshot()))[0]).toMatchObject({
    inFlightBatch: [],
    waiting: [],
  })
})

test("worker cleanup has a deadline", async () => {
  const worker = spawn({
    command: [process.execPath, fixture, "settle"],
    lease,
    directory: process.cwd(),
    force: false,
    cleanupTimeoutMs: 50,
    onExit: () => new Promise(() => undefined),
  })
  const started = Date.now()
  expect(await worker.result).toEqual({ type: "settled" })
  expect(Date.now() - started).toBeLessThan(4_000)
})

test("an explicit interrupt aborts an in-flight host RPC", async () => {
  let aborted = false
  const worker = spawn({
    command: [process.execPath, fixture, "device"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    onDeviceRequest: (_message, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted = true
            reject(signal.reason)
          },
          { once: true },
        )
      }),
  })
  await Bun.sleep(700)
  expect(await worker.interrupt()).toEqual({ type: "interrupted" })
  expect(aborted).toBe(true)
})

test("interrupt aborts a queued host Effect without admitting or starting provider work", async () => {
  const scheduler = SessionScheduler.make()
  await Effect.runPromise(
    scheduler.admit({
      sessionID: "ses_device_blocker",
      deviceKey: "provider/model",
      sessionClass: "interactive-focused",
    }),
  )
  const messages: string[] = []
  const worker = spawn({
    command: [process.execPath, fixture, "device-batch"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    interruptGraceMs: 100,
    onMessage: (message) => messages.push(message.type),
    onDeviceRequest: (message, signal) =>
      Effect.runPromise(SessionWorkerDeviceBridge.handle({ scheduler, lease, message }), { signal }),
    onExit: (outcome) => Effect.runPromise(SessionWorkerDeviceBridge.reclaim(scheduler, lease, outcome)),
  })
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await Effect.runPromise(scheduler.snapshot()))[0]?.waiting.includes(lease.sessionID)) break
    await Bun.sleep(10)
  }
  expect((await Effect.runPromise(scheduler.snapshot()))[0]?.waiting).toContain(lease.sessionID)

  expect(await worker.interrupt()).toEqual({ type: "interrupted" })

  expect(messages).toContain("device-admit")
  expect(messages).not.toContain("device-report")
  expect((await Effect.runPromise(scheduler.snapshot()))[0]?.waiting).toEqual([])
})

test("interrupt cancels an in-flight host publication Effect before worker cleanup completes", async () => {
  let started!: () => void
  const publicationStarted = new Promise<void>((resolve) => {
    started = resolve
  })
  let interrupted = false
  let published = false
  const worker = spawn({
    command: [process.execPath, fixture, "publish"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    interruptGraceMs: 100,
    onPublishEvent: (message, signal) =>
      Effect.runPromise(
        Effect.sync(started).pipe(
          Effect.andThen(Effect.never),
          Effect.andThen(
            Effect.sync(() => {
              published = true
              return {
                version: 1 as const,
                type: "event-published" as const,
                sessionID: message.sessionID,
                attemptID: message.attemptID,
                generation: message.generation,
                requestID: message.requestID,
                eventID: EventV2.ID.create(),
              }
            }),
          ),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted = true
            }),
          ),
        ),
        { signal },
      ),
  })
  await publicationStarted

  expect(await worker.interrupt()).toEqual({ type: "interrupted" })

  expect(interrupted).toBe(true)
  expect(published).toBe(false)
})

test("production worker handlers thread the supervisor lifetime signal into every host Effect", async () => {
  const source = await fs.readFile(new URL("./execution.ts", import.meta.url), "utf8")
  const handlers = [
    "onHeartbeat",
    "onPublishEvent",
    "onDeviceRequest",
    "onInteractionRequest",
    "onLocalModelRequest",
    "onDriveStateRequest",
    "onExecutionRequest",
  ]
  for (const handler of handlers) {
    expect(source).toContain(`${handler}: (message, signal) =>`)
  }
  expect(source.match(/\{\s*signal,?\s*\}/g)?.length).toBeGreaterThanOrEqual(handlers.length)
})

test("access checks execute in host-owned services", async () => {
  const handled: string[] = []
  const access = {
    check: () => Effect.void,
    fullAccess: () => Effect.die("unused"),
    folders: () => Effect.die("unused"),
  } as Access.Interface
  const worker = spawn({
    command: [process.execPath, fixture, "interaction"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    onInteractionRequest: (message) => {
      handled.push(message.type)
      return Effect.runPromise(
        SessionWorkerInteractionBridge.handle({
          access,
          colleague: {
            deliver: () => Effect.die("unused"),
            deliverGroup: () => Effect.die("unused"),
            promptAsOperator: () => Effect.die("unused"),
            hire: () => Effect.die("unused"),
            setSuperior: () => Effect.die("unused"),
            retire: () => Effect.die("unused"),
          },
          lease,
          message,
        }),
      )
    },
  })
  expect(await worker.result).toEqual({ type: "settled" })
  expect(handled).toEqual(["access-check"])
})

test("the standard worker entrypoint publishes through the host and settles", async () => {
  const published: string[] = []
  const worker = spawn({
    command: [process.execPath, entrypointFixture, "publish"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 500,
    onPublishEvent: async (message) => {
      published.push(message.eventType)
      return {
        version: 1,
        type: "event-published",
        sessionID: message.sessionID,
        attemptID: message.attemptID,
        generation: message.generation,
        requestID: message.requestID,
        eventID: EventV2.ID.create(),
      }
    },
  })
  expect(await worker.result).toEqual({ type: "settled" })
  expect(published).toEqual(["session.next.synthetic"])
})

test("cooperative handoff is distinct from completion and failure even when interruption is caught", async () => {
  for (const mode of ["cooperate", "cooperate-caught"] as const) {
    for (const outcome of ["applied", "yield"] as const) {
      const worker = spawn({
        command: [process.execPath, entrypointFixture, mode],
        lease,
        directory: process.cwd(),
        force: false,
        startupTimeoutMs: 8_000,
        heartbeatTimeoutMs: 500,
        onExecutionRequest: async (message) => {
          expect(message.type).toBe("execution-cooperate")
          return {
            version: 1,
            type: "execution-result",
            sessionID: message.sessionID,
            attemptID: message.attemptID,
            generation: message.generation,
            requestID: message.requestID,
            outcome,
          }
        },
      })
      expect(await worker.result).toEqual({ type: outcome === "yield" ? "yielded" : "settled" })
    }
  }
}, 20_000)

test("worker diagnostics stay on stderr and cannot corrupt the stdout protocol", async () => {
  const worker = spawn({
    command: [process.execPath, entrypointFixture, "log"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
  })
  expect(await worker.result).toEqual({ type: "settled" })
})

test("a standard worker exits cleanly when interrupted", async () => {
  const worker = spawn({
    command: [process.execPath, entrypointFixture, "interrupt"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 500,
    interruptGraceMs: 500,
  })
  await Bun.sleep(100)
  expect(await worker.interrupt()).toEqual({ type: "interrupted" })
})

test("the standard worker keeps execution checkpoints and heartbeats host-owned", async () => {
  const advanced: string[] = []
  const contextUpdates: string[] = []
  const receipts: string[] = []
  let heartbeats = 0
  const attempts = {
    start: () => Effect.succeed(lease),
    owns: () => Effect.succeed(true),
    advance: (_lease, phase, checkpoint) =>
      Effect.sync(() => {
        advanced.push(`${phase}:${checkpoint}`)
      }),
    toolDispatched: (_lease, receipt) =>
      Effect.sync(() => receipts.push(`dispatch:${receipt.callID}:${receipt.sideEffect}`)),
    toolSettled: (_lease, callID) => Effect.sync(() => receipts.push(`settle:${callID}`)),
    servedBy: (_lease, fingerprint) => Effect.sync(() => receipts.push(`served:${fingerprint}`)),
    heartbeat: () =>
      Effect.sync(() => {
        heartbeats++
      }),
    providerStarted: () => Effect.void,
    providerToolProtocol: () => Effect.void,
    providerSettled: () => Effect.void,
    providerRecovery: () => Effect.succeed(undefined),
    settle: () => Effect.succeed("committed" as const),
    requestInterrupt: () => Effect.void,
    recoverFailure: () => Effect.succeed({ outcome: "superseded" as const }),
    get: () => Effect.succeed(undefined),
    list: () => Effect.succeed([]),
    authorizeRetry: () => Effect.void,
    recoverStale: () => Effect.succeed([]),
  } as SessionExecutionAttempt.Interface
  const worker = spawn({
    command: [process.execPath, entrypointFixture, "execution"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 500,
    onHeartbeat: (message) => Effect.runPromise(SessionWorkerExecutionBridge.heartbeat({ attempts, lease, message })),
    onExecutionRequest: (message) =>
      Effect.runPromise(
        SessionWorkerExecutionBridge.handle({
          attempts,
          lease,
          message,
          contextUpdated: (update) => Effect.sync(() => contextUpdates.push(update.text)).pipe(Effect.asVoid),
        }),
      ),
  })
  expect(await worker.result).toEqual({ type: "settled" })
  expect(advanced).toEqual(["provider:mark"])
  expect(contextUpdates).toEqual(["context changed"])
  expect(receipts).toEqual([
    "dispatch:call_fixture:idempotent-write",
    "settle:call_fixture",
    "served:vllm-fixture-a44fe734",
  ])
  expect(heartbeats).toBeGreaterThan(0)
})

test("a CPU-wedged session cannot delay an unrelated session and is reaped by heartbeat silence", async () => {
  const wedged = spawn({
    command: [process.execPath, fixture, "busy"],
    lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_wedged"), attemptID: "exe_wedged" },
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 350,
  })
  const started = Date.now()
  const healthy = spawn({
    command: [process.execPath, fixture, "settle"],
    lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_healthy"), attemptID: "exe_healthy" },
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
  })
  expect(await healthy.result).toEqual({ type: "settled" })
  expect(Date.now() - started).toBeLessThan(4_000)
  expect(await wedged.result).toMatchObject({ type: "heartbeat-timeout", limitMs: 350 })
  expect(activeWorkerCount()).toBe(0)
})

test("a healthy async wait survives the same deadline because heartbeats continue", async () => {
  const worker = spawn({
    command: [process.execPath, entrypointFixture, "interrupt"],
    lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_async_wait"), attemptID: "exe_async_wait" },
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 200,
    interruptGraceMs: 500,
  })
  await Bun.sleep(700)
  expect(activeWorkerCount()).toBe(1)
  expect(await worker.interrupt()).toEqual({ type: "interrupted" })
})

test("a synchronous bash preflight wedge is stopped by the host launch deadline", async () => {
  const worker = spawn({
    command: [process.execPath, fixture, "bash-prelaunch-busy"],
    lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_bash_wedge"), attemptID: "exe_bash_wedge" },
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    commandLaunchTimeoutMs: 250,
    onExecutionRequest: async (message) => ({
      version: SessionWorkerProtocol.VERSION,
      type: "execution-result",
      sessionID: message.sessionID,
      attemptID: message.attemptID,
      generation: message.generation,
      requestID: message.requestID,
      outcome: "applied",
    }),
  })
  expect(await worker.result).toEqual({
    type: "command-launch-timeout",
    callID: "call_bash_wedged",
    limitMs: 250,
  })
  expect(activeWorkerCount()).toBe(0)
})

test("🔴 a silent wedge names what the host last heard before it stopped", async () => {
  const worker = spawn({
    command: [process.execPath, fixture, "bash-prelaunch-busy"],
    lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_last_heard"), attemptID: "exe_last_heard" },
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 300,
    commandLaunchTimeoutMs: 30_000,
    onExecutionRequest: async (message) => ({
      version: SessionWorkerProtocol.VERSION,
      type: "execution-result",
      sessionID: message.sessionID,
      attemptID: message.attemptID,
      generation: message.generation,
      requestID: message.requestID,
      outcome: "applied",
    }),
  })

  const outcome = await worker.result
  expect(outcome.type).toBe("heartbeat-timeout")
  if (outcome.type !== "heartbeat-timeout") throw new Error("expected a heartbeat timeout")
  expect(outcome.lastHeard).toBe("execution-tool-dispatched")
  expect(outcome.lastHeardAgoMs).toBeGreaterThan(0)
})

test("a long-running bash call is not mistaken for a launch wedge while its worker heartbeats", async () => {
  const worker = spawn({
    command: [process.execPath, fixture, "bash-running"],
    lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_bash_running"), attemptID: "exe_bash_running" },
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 2_000,
    commandLaunchTimeoutMs: 250,
    onExecutionRequest: async (message) => ({
      version: SessionWorkerProtocol.VERSION,
      type: "execution-result",
      sessionID: message.sessionID,
      attemptID: message.attemptID,
      generation: message.generation,
      requestID: message.requestID,
      outcome: "applied",
    }),
  })
  expect(await worker.result).toEqual({ type: "settled" })
})

test("one crashing session leaves its concurrent peer alive", async () => {
  const crashed = spawn({
    command: [process.execPath, fixture, "crash"],
    lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_crash"), attemptID: "exe_crash" },
    directory: process.cwd(),
    force: false,
  })
  const peer = spawn({
    command: [process.execPath, fixture, "settle"],
    lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_peer"), attemptID: "exe_peer" },
    directory: process.cwd(),
    force: false,
  })
  expect(await crashed.result).toEqual({ type: "exited", code: 42 })
  expect(await peer.result).toEqual({ type: "settled" })
  expect(activeWorkerCount()).toBe(0)
})

test("a worker over the ceiling is killed on memory MEASURED FROM OUTSIDE, not on what it claims", async () => {
  const worker = spawn({
    command: [process.execPath, fixture, "memory"],
    lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_memory"), attemptID: "exe_memory" },
    directory: process.cwd(),
    force: false,
    memoryLimitBytes: 1,
  })
  const outcome = await worker.result
  expect(outcome.type).toBe("memory-limit")
  if (outcome.type !== "memory-limit") throw new Error(`unreachable: ${outcome.type}`)
  expect(outcome.heldBytes).toBeGreaterThan(1)
  expect(outcome.limitBytes).toBe(1)
  expect(["commit", "rss"]).toContain(outcome.metric)
  expect(activeWorkerCount()).toBe(0)
})

test("a deleted session folder is named as the fault, not the interpreter", async () => {
  const missing = path.join(os.tmpdir(), `novaclaw-worker-gone-${crypto.randomUUID()}`)
  expect(
    await fs.stat(missing).then(
      () => true,
      () => false,
    ),
  ).toBe(false)
  const attempt = () =>
    spawn({
      command: [process.execPath, fixture, "settle"],
      lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_gone"), attemptID: "exe_gone" },
      directory: missing,
      force: false,
    })
  expect(attempt).toThrow(missing)
  expect(() => attempt()).not.toThrow(path.basename(process.execPath))
  expect(activeWorkerCount()).toBe(0)
})

test("interrupt tree-kills a tool subprocess owned by the isolated session", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "novaclaw-worker-tree-"))
  const marker = path.join(directory, "leaked.txt")
  try {
    const worker = spawn({
      command: [process.execPath, fixture, "child", marker],
      lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_child"), attemptID: "exe_child" },
      directory: process.cwd(),
      force: false,
      interruptGraceMs: 100,
    })
    await Bun.sleep(150)
    expect(await worker.interrupt()).toEqual({ type: "interrupted" })
    await Bun.sleep(1_100)
    expect(
      await fs.stat(marker).then(
        () => true,
        () => false,
      ),
    ).toBe(false)
    expect(activeWorkerCount()).toBe(0)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
})


test("🔴 a wedge reports the longest gap between beats the worker SURVIVED", async () => {
  const worker = spawn({
    command: [process.execPath, fixture, "beat-then-wedge"],
    lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_gap"), attemptID: "exe_gap" },
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 400,
    commandLaunchTimeoutMs: 30_000,
  })

  const outcome = await worker.result
  expect(outcome.type).toBe("heartbeat-timeout")
  if (outcome.type !== "heartbeat-timeout") throw new Error("expected a heartbeat timeout")
  expect(outcome.worstBeatGapMs).toBeGreaterThan(0)
  expect(outcome.worstBeatGapMs).toBeLessThan(400)
})

test("🔴 a wedge names its pid WHILE it is still wedged, so its threads can be read from outside", async () => {
  const written: string[] = []
  const original = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: unknown) => {
    written.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    const worker = spawn({
      command: [process.execPath, fixture, "beat-then-wedge"],
      lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_stale"), attemptID: "exe_stale" },
      directory: process.cwd(),
      force: false,
      startupTimeoutMs: 8_000,
      heartbeatTimeoutMs: 600,
      commandLaunchTimeoutMs: 30_000,
    })
    expect(await worker.result).toMatchObject({ type: "heartbeat-timeout" })
    const line = written.join("").split("\n").find((each) => each.includes("[beat]"))
    expect(line).toBeDefined()
    expect(line).toContain(`pid=${worker.pid}`)
    expect(line).toMatch(/stale=\d+ms/)
    expect(line).toContain("lastHeard=")
    expect(line).toMatch(/worstSurvivedGap=\d+ms/)
  } finally {
    process.stderr.write = original
  }
})
test("🔴 a reaped worker leaves its last stage mark, stderr tail and outside reading in the reap record", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "novaclaw-reap-record-"))
  const file = path.join(directory, "worker-reaps.jsonl")
  try {
    const worker = spawn({
      command: [process.execPath, fixture, "stage-then-park"],
      lease: { ...lease, sessionID: SessionSchema.ID.make("ses_worker_reap_record"), attemptID: "exe_reap_record" },
      directory: process.cwd(),
      force: false,
      startupTimeoutMs: 8_000,
      heartbeatTimeoutMs: 800,
      commandLaunchTimeoutMs: 30_000,
      reapRecordFile: file,
    })
    const outcome = await worker.result
    expect(outcome.type).toBe("heartbeat-timeout")
    if (outcome.type !== "heartbeat-timeout") throw new Error("expected a heartbeat timeout")
    expect(outcome.evidence).toContain("Last stage mark: [stage] mark:tool-settled-probe")
    expect(outcome.evidence).toContain(file)
    const [entry] = (await fs.readFile(file, "utf8")).trim().split("\n").map((line) => JSON.parse(line))
    expect(entry.pid).toBe(worker.pid)
    expect(entry.sessionID).toBe("ses_worker_reap_record")
    expect(entry.marks["[stage]"]).toContain("mark:tool-settled-probe")
    expect(entry.marks["[lock]"]).toContain("update probe")
    expect(entry.tail.some((line: string) => line.includes("mark:tool-settled-probe"))).toBe(true)
    if (process.platform === "win32" || process.platform === "linux") {
      expect(entry.reaped.pid ?? worker.pid).toBe(worker.pid)
      expect(entry.reaped.main.state).toBe(process.platform === "win32" ? "waiting" : "S")
      expect(entry.stale).toBeDefined()
      expect(entry.reaped.cpuMs - entry.stale.cpuMs).toBeLessThan(100)
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
})

test("🔴 a request the worker cancels is interrupted on the host and never answered", async () => {
  let aborted = false
  const worker = spawn({
    command: [process.execPath, fixture, "revocation-cancel"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 4_000,
    onDeviceRequest: (_message, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          aborted = true
          reject(new Error("interrupted"))
        })
      }),
  })
  expect(await worker.result).toEqual({ type: "settled" })
  expect(aborted).toBe(true)
})
