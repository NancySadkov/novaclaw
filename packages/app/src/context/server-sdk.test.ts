import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { createReconnectRecoveryBarrier, resumeStreamAfterPageShow } from "./server-sdk"
import { enqueueEvent, EVENT_BACKLOG_LIMIT, EventBacklogOverflowError } from "./global-sync/event-backlog"


describe("resumeStreamAfterPageShow", () => {
  test("restarts a stream only after a back-forward cache restore", () => {
    let starts = 0
    const start = () => starts++

    resumeStreamAfterPageShow({ persisted: false } as PageTransitionEvent, start)
    resumeStreamAfterPageShow({ persisted: true } as PageTransitionEvent, start)

    expect(starts).toBe(1)
  })
})

describe("the stream ladder is told when the instance is still starting", () => {
  const source = () => {
    const code = fs
      .readFileSync(path.join(import.meta.dir, "server-sdk.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n")
    expect(code.length, "server-sdk.tsx must be readable — a moved file must fail LOUDLY").toBeGreaterThan(500)
    return code
  }

  test("the loop is given the start-aware delay, never the bare outage schedule", () => {
    const code = source()
    expect(code).toContain("streamRetryDelayMs")
    expect(code).not.toMatch(/delay:\s*reconnectDelayMs/)
    expect(code).toMatch(/starting:\s*supervisorPhase\(\)\?\.phase === "starting"/)
  })

  test("the loop is given the window, so the failures earned against a dead port are discarded", () => {
    const code = source()
    expect(code).toContain("useSupervisorPhase")
    expect(code).toMatch(/retryNow:\s*\(\) => startWindow\?\.signal/)
  })

  test("a window is opened only on the TRANSITION into starting, and spent on the way out", () => {
    const code = source()
    expect(code).toMatch(/current === "starting" && previous !== "starting"/)
    expect(code).toMatch(/current === "running" && previous !== "running"/)
  })

  test("an instance that is merely down opens no window, so the ladder's restraint is untouched", () => {
    const code = source()
    const opens = code.match(/startWindow = new AbortController\(\)/g) ?? []
    expect(opens).toHaveLength(1)
    expect(code).not.toMatch(/if \(current === "running"\) startWindow/)
  })

  test("🔴 a half-open ATTEMPT during a start is bounded by the short establishment heartbeat", () => {
    const code = source()
    expect(code).toContain("streamHeartbeatMs")
    expect(code).toMatch(/resetHeartbeat\(streamHeartbeatMs\(supervisorPhase\(\)\?\.phase === "starting"\)\)/)
    expect(code).toMatch(/resetHeartbeat = \(timeoutMs: number = HEARTBEAT_TIMEOUT_MS\)/)
  })

  test("🔴 the running edge abandons the in-flight attempt, not only the sleep", () => {
    const code = source()
    const running = code.slice(code.indexOf('if (current === "running"'))
    expect(running).toMatch(/startWindow\?\.abort\(\)[\s\S]*attempt\?\.abort\(\)/)
  })
})

describe("event backlog", () => {
  test("forces resynchronization at the fixed queue limit", () => {
    const queue: number[] = []
    for (let index = 0; index < EVENT_BACKLOG_LIMIT; index++) enqueueEvent(queue, index)

    expect(queue).toHaveLength(EVENT_BACKLOG_LIMIT)
    expect(() => enqueueEvent(queue, EVENT_BACKLOG_LIMIT)).toThrow(EventBacklogOverflowError)
    expect(queue).toHaveLength(EVENT_BACKLOG_LIMIT)
  })

  test("the live stream discards stale batches and reconnects on overflow", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "server-sdk.tsx"), "utf8")
    const code = source
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n")

    expect(code).toContain("enqueueEvent(queue, { directory, payload })")
    expect(code).toMatch(/queue\.length = 0[\s\S]*buffer\.length = 0[\s\S]*throw error/)
    expect(code).toContain("if (error instanceof EventBacklogOverflowError) return")
  })
})

describe("reconnect recovery is a connection barrier", () => {
  test("the production stream delegates connection state and transcript recovery to the tested loop", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "server-sdk.tsx"), "utf8")
    expect(source).toContain("await runReconnectingStream({")
    expect(source).toContain("recover: (signal) => reconnectRecovery.run(signal)")
    expect(source).toContain("sseMaxRetryAttempts: 1")
    expect(source).toContain("setReconnectAttemptNumber(displayAttempt)")
    expect(source).toContain("setStreamStatus(status)")
  })

  test("arms the stream heartbeat at attempt start, so a hanging open cannot park the loop", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "server-sdk.tsx"), "utf8")
    const start = source.indexOf("attemptStarted: (controller) => {")
    const end = source.indexOf("attemptFinished: (controller) => {")

    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)

    const code = source
      .slice(start, end)
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n")

    expect(code).toContain("resetHeartbeat(streamHeartbeatMs(")
  })

  test("does not settle before every registered recovery settles", async () => {
    let release!: () => void
    const pending = new Promise<void>((resolve) => (release = resolve))
    const barrier = createReconnectRecoveryBarrier()
    barrier.register(() => pending)
    let settled = false

    const settling = barrier.run().then(() => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)

    release()
    await settling
    expect(settled).toBe(true)
  })

  test("a failed projection keeps connected closed while independent projections still recover", async () => {
    const barrier = createReconnectRecoveryBarrier()
    let recovered = false
    barrier.register(() => {
      throw new Error("transcript read failed")
    })
    barrier.register(async () => {
      recovered = true
    })
    await expect(barrier.run()).rejects.toThrow("reconnect recovery failed")
    expect(recovered).toBe(true)
  })

  test("the native transcript is registered on the barrier rather than refreshed after connected", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "server-sync.tsx"), "utf8")
    expect(source).toMatch(
      /serverSDK\.reconnectRecovery\.register\(\(signal\) =>\s*nativeMessages\.reconcileAll\(signal\)/,
    )
    expect(source).not.toContain(
      'if ((event.type as string) === "server.connected") void nativeMessages.reconcileAll()',
    )
  })
})
