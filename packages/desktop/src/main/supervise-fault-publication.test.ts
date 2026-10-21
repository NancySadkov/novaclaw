import { afterEach, describe, expect, mock, test } from "bun:test"
import { EventEmitter } from "node:events"
import { StartupFault } from "@novaclaw/schema/startup-fault"


const FORK_SLOT = Symbol.for("novaclaw.desktop.test.sidecar-fork")
type ForkHook = () => FailingChild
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

const FAULT_MESSAGE = [
  "Configuration is invalid at sqlite-stores",
  "? Unrecognized key: disabled_providers",
].join("\n")

class FailingChild extends EventEmitter {
  readonly stdout = null
  readonly stderr = null
  killed = false
  postMessage(message: { type: string }) {
    if (message.type === "start")
      queueMicrotask(() => this.emit("message", { type: "error", error: { message: FAULT_MESSAGE } }))
    if (message.type === "stop") queueMicrotask(() => this.emit("exit", 0))
  }
  kill() {
    this.killed = true
    queueMicrotask(() => this.emit("exit", 1))
  }
}

afterEach(() => {
  slot[FORK_SLOT] = undefined
})

const freePort = (): number => {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") })
  const port = Number(probe.port)
  probe.stop(true)
  return port
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("startup fault publication", () => {
  test(
    "answers the instance port with the child's own reason once the restart ladder gives up",
    async () => {
      const port = freePort()
      const controller = new AbortController()
      const notes: string[] = []
      slot[FORK_SLOT] = () => new FailingChild()

      await expect(
        superviseLocalServer("127.0.0.1", port, "", {
          signal: controller.signal,
          onState: () => {},
          onStderr: (message) => notes.push(message),
        }),
      ).rejects.toThrow(FAULT_MESSAGE)
      try {
        let fault: StartupFault.Fault | undefined
        for (let attempt = 0; attempt < 60 && fault === undefined; attempt++) {
          await sleep(50)
          const response = await fetch(`http://127.0.0.1:${port}/global/health`).catch(() => undefined)
          if (!response) continue
          expect(response.status).toBe(StartupFault.STATUS)
          expect(response.headers.get(StartupFault.HEADER)).toBe("1")
          fault = StartupFault.read(await response.json())
        }
        expect(fault).toEqual({ message: FAULT_MESSAGE })
        expect(notes.some((note) => note.includes("publishing the startup fault"))).toBe(true)
      } finally {
        controller.abort()
      }
    },
    60_000,
  )

  test(
    "publishes nothing on an intentional stop",
    async () => {
      const port = freePort()
      const controller = new AbortController()
      slot[FORK_SLOT] = () => new FailingChild()

      const started = superviseLocalServer("127.0.0.1", port, "", {
        signal: controller.signal,
        onState: () => {},
        onStderr: () => {},
      })
      controller.abort()
      await started.catch(() => undefined)
      await sleep(150)
      expect(await fetch(`http://127.0.0.1:${port}/global/health`).catch(() => undefined)).toBeUndefined()
    },
    60_000,
  )
})
