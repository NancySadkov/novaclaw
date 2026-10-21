import { expect, test } from "bun:test"
import path from "node:path"
import { EventV2 } from "@novaclaw/core/event"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { spawn } from "../../src/session-worker/supervisor"


const fixture = path.resolve(import.meta.dir, "../fixtures/session-worker.ts")
const lease = {
  sessionID: SessionSchema.ID.make("ses_worker_rpc_serialization"),
  attemptID: "exe_worker_rpc_serialization",
  generation: 1,
  ownerID: "host-test",
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

test("a blocking interaction RPC does not stall a concurrent ordered publication", async () => {
  let publicationReached!: () => void
  const publicationStarted = new Promise<void>((resolve) => {
    publicationReached = resolve
  })
  let permissionBlocked = false
  let publicationSawPermissionBlocked = false

  const worker = spawn({
    command: [process.execPath, fixture, "blocking-interaction"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 20_000,
    onInteractionRequest: async (message) => {
      permissionBlocked = true
      await Promise.race([publicationStarted, delay(3_000)])
      permissionBlocked = false
      return {
        version: 1,
        type: "permission-result",
        sessionID: message.sessionID,
        attemptID: message.attemptID,
        generation: message.generation,
        requestID: message.requestID,
        outcome: "allowed",
      }
    },
    onPublishEvent: async (message) => {
      publicationSawPermissionBlocked = permissionBlocked
      publicationReached()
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
  expect(publicationSawPermissionBlocked).toBe(true)
}, 20_000)

test("ordered publications still cannot overtake one another", async () => {
  const order: string[] = []
  const worker = spawn({
    command: [process.execPath, fixture, "publish"],
    lease,
    directory: process.cwd(),
    force: false,
    startupTimeoutMs: 8_000,
    heartbeatTimeoutMs: 20_000,
    onPublishEvent: async (message) => {
      order.push(`enter:${message.requestID}`)
      if (message.requestID === "rpc_1") await delay(150)
      order.push(`exit:${message.requestID}`)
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
  expect(order).toEqual(["enter:rpc_1", "exit:rpc_1", "enter:rpc_2", "exit:rpc_2"])
}, 20_000)
