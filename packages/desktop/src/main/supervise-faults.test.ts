import { afterEach, describe, expect, mock, test } from "bun:test"
import { EventEmitter } from "node:events"
import { FAST_CRASH_GIVEUP, LIVENESS_FAILURE_LIMIT, type SuperviseStatus } from "@novaclaw/script/supervise"


const FORK_SLOT = Symbol.for("novaclaw.desktop.test.sidecar-fork")
type ForkHook = () => FakeChild
const slot = globalThis as unknown as Record<symbol, ForkHook | undefined>

void mock.module("electron", () => ({
  default: {},
  app: { on: () => {}, off: () => {}, isPackaged: false, getAppPath: () => "/development/desktop" },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  utilityProcess: {
    fork: () => {
      const hook = slot[FORK_SLOT]
      if (!hook) throw new Error("no sidecar fork hook installed for this test")
      return hook()
    },
  },
}))
void mock.module("./logging", () => ({ getLogger: () => ({ log: () => {} }) }))
void mock.module("./store", () => ({ getStore: () => ({ get: () => null, set: () => {}, delete: () => {} }) }))

const { superviseLocalServer } = await import("./server")

type Behaviour = "ready" | "ready-then-die" | "die-before-ready-once" | "silent"

class FakeChild extends EventEmitter {
  readonly stdout = null
  readonly stderr = null
  killed = false
  static firstBootFailed = false
  constructor(private readonly behaviour: Behaviour) {
    super()
  }
  postMessage(message: { type: string }) {
    if (message.type === "start")
      queueMicrotask(() => {
        if (this.behaviour === "silent") return
        if (this.behaviour === "die-before-ready-once" && !FakeChild.firstBootFailed) {
          FakeChild.firstBootFailed = true
          this.emit("exit", 1)
          return
        }
        this.emit("message", { type: "ready" })
        if (this.behaviour === "ready-then-die") setTimeout(() => this.emit("exit", 9), 20)
      })
    if (message.type === "stop") queueMicrotask(() => this.emit("exit", 0))
  }
  kill() {
    this.killed = true
    queueMicrotask(() => this.emit("exit", 1))
  }
}

const PORT = 41391
let healthAnswers = true
const health = Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  fetch: (request: Request) =>
    new URL(request.url).pathname === "/global/health" && healthAnswers
      ? Response.json({ healthy: true })
      : new Response("down", { status: 503 }),
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function harness(behaviour: Behaviour) {
  const forks: FakeChild[] = []
  const states: SuperviseStatus[] = []
  slot[FORK_SLOT] = () => {
    const child = new FakeChild(behaviour)
    forks.push(child)
    return child
  }
  return {
    forks,
    states,
    setBehaviour: (next: Behaviour) => {
      slot[FORK_SLOT] = () => {
        const child = new FakeChild(next)
        forks.push(child)
        return child
      }
    },
    start: (signal?: AbortSignal) =>
      superviseLocalServer("127.0.0.1", PORT, "", { signal, onState: (state) => states.push(state) }),
    until: async (predicate: () => boolean, timeoutMs: number) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline && !predicate()) await sleep(50)
      return predicate()
    },
  }
}

afterEach(() => {
  slot[FORK_SLOT] = undefined
  healthAnswers = true
})

describe("sidecar supervisor fault classification", () => {
  test("🔴 a fast PRE-READY failure heals instead of ending startup", async () => {
    FakeChild.firstBootFailed = false
    const h = harness("die-before-ready-once")
    const supervised = await h.start()
    expect(h.forks.length).toBeGreaterThanOrEqual(2)
    expect(h.states.some((state) => state.phase === "restarting")).toBe(true)
    await supervised.listener.stop().catch(() => undefined)
  })

  test("an abrupt post-ready exit is a CRASH: it restarts, on a bounded delay it reports", async () => {
    const h = harness("ready")
    const supervised = await h.start()
    await supervised.health.wait
    expect(h.forks.length).toBe(1)
    expect(h.states).toEqual([{ phase: "running" }])

    h.forks[0]!.emit("exit", 3)

    expect(await h.until(() => h.forks.length === 2, 8_000)).toBe(true)
    const restarting = h.states.find((state) => state.phase === "restarting")
    expect(restarting).toEqual({ phase: "restarting", reason: "crash", attempt: 1, nextAttemptInMs: 1_000 })
    expect(await h.until(() => h.states.filter((s) => s.phase === "running").length === 2, 8_000)).toBe(true)
    await supervised.listener.stop()
  }, 30_000)

  test("an INTENTIONAL stop is not a crash: no restart, no fault reason, a `stopped` terminal state", async () => {
    const h = harness("ready")
    const supervised = await h.start()
    await supervised.health.wait
    expect(h.forks.length).toBe(1)
    h.states.length = 0

    await supervised.listener.stop()
    await sleep(2_500)

    expect(h.forks.length).toBe(1)
    expect(h.states).toContainEqual({ phase: "stopped" })
    expect(h.states.some((state) => state.phase === "restarting")).toBe(false)
    expect(h.states.some((state) => state.phase === "gave-up")).toBe(false)
  }, 30_000)

  test("repeated fast crashes are BOUNDED and end in a reported terminal state", async () => {
    const h = harness("ready")
    const supervised = await h.start()
    await supervised.health.wait
    h.setBehaviour("ready-then-die")
    h.forks[0]!.emit("exit", 9)

    expect(await h.until(() => h.states.some((state) => state.phase === "gave-up"), 40_000)).toBe(true)
    expect(h.states.at(-1)).toEqual({ phase: "gave-up", reason: "crash", attempts: FAST_CRASH_GIVEUP - 1 })
    expect(h.forks.length).toBe(FAST_CRASH_GIVEUP)

    const settled = h.forks.length
    await sleep(6_000)
    expect(h.forks.length).toBe(settled)
    await supervised.listener.stop()
  }, 90_000)

  test("a hung child is UNRESPONSIVE, a distinct reason from a crash", async () => {
    const h = harness("ready")
    const supervised = await h.start()
    await supervised.health.wait
    healthAnswers = false

    expect(
      await h.until(() => h.states.some((state) => state.phase === "restarting"), (LIVENESS_FAILURE_LIMIT + 3) * 3_000),
    ).toBe(true)
    const restarting = h.states.find((state) => state.phase === "restarting")
    expect(restarting).toMatchObject({ phase: "restarting", reason: "unresponsive" })
    expect(h.forks[0]!.killed).toBe(true)
    await supervised.listener.stop()
  }, 60_000)
})

process.on("beforeExit", () => void health.stop(true))

test("cancelling the first pending spawn kills its child and never enters the retry ladder", async () => {
  const h = harness("silent")
  const abort = new AbortController()
  const start = h.start(abort.signal)
  void start.catch(() => undefined)
  expect(h.forks).toHaveLength(1)
  const child = h.forks[0]!
  child.kill = () => {
    child.killed = true
  }
  let settled = false
  void start.catch(() => {
    settled = true
  })
  const reason = new Error("quit during startup")
  abort.abort(reason)
  await Promise.resolve()
  await Promise.resolve()
  expect(child.killed).toBe(true)
  expect(settled).toBe(false)
  child.emit("exit", 1)
  await expect(start).rejects.toBe(reason)
  expect(h.forks[0]!.killed).toBe(true)
  expect(h.states.some((state) => state.phase === "restarting")).toBe(false)
})

test("cancelling during pre-ready retry backoff does not spawn a replacement", async () => {
  FakeChild.firstBootFailed = false
  const h = harness("die-before-ready-once")
  const abort = new AbortController()
  const start = h.start(abort.signal)
  void start.catch(() => undefined)
  expect(await h.until(() => h.states.some((state) => state.phase === "restarting"), 500)).toBe(true)
  abort.abort(new Error("quit during backoff"))
  await expect(start).rejects.toBeInstanceOf(Error)
  expect(h.forks).toHaveLength(1)
})
