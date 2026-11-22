import { expect, test } from "bun:test"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { EventV2 } from "@novaclaw/core/event"
import { SessionWorkerClient } from "./client"

const lease = {
  sessionID: SessionSchema.ID.make("ses_worker_client"),
  attemptID: "exe_worker_client",
  generation: 3,
  ownerID: "host-test",
}
const identity = { version: 1 as const, ...lease }

const publish = (requestID: string): SessionWorkerClient.Request => ({
  ...identity,
  type: "publish-event",
  requestID,
  eventType: "session.next.synthetic",
  data: { sessionID: lease.sessionID },
})

test("correlates replies and leaves lifecycle messages for the entrypoint", async () => {
  const sent: Array<SessionWorkerClient.Request | SessionWorkerClient.Cancel> = []
  const client = SessionWorkerClient.make({ lease, send: (message) => sent.push(message) })
  const result = client.request(publish("rpc_1"))
  expect(sent).toHaveLength(1)
  expect(client.accept({ ...identity, type: "interrupt" })).toBe(false)
  expect(
    client.accept({
      ...identity,
      type: "event-published",
      requestID: "rpc_1",
      eventID: EventV2.ID.create(),
    }),
  ).toBe(true)
  expect((await result).type).toBe("event-published")
  expect(client.pendingCount()).toBe(0)
})

test("rejects incompatible replies and all pending waits on close", async () => {
  const client = SessionWorkerClient.make({ lease, send: () => undefined })
  const first = client.request(publish("rpc_bad"))
  client.accept({ ...identity, type: "device-admitted", requestID: "rpc_bad", admission: "granted" })
  await expect(first).rejects.toThrow("incompatible worker RPC")

  const closed = SessionWorkerClient.make({ lease, send: () => undefined })
  const waiting = closed.request(publish("rpc_waiting"))
  closed.close(new Error("worker stopping"))
  await expect(waiting).rejects.toThrow("worker stopping")
  expect(closed.pendingCount()).toBe(0)
})

test("stale identity never sends", async () => {
  let sends = 0
  const client = SessionWorkerClient.make({ lease, send: () => sends++ })
  const inflight = client.request(publish("rpc_ok"))
  expect(client.pendingCount()).toBe(1)

  await expect(client.request({ ...publish("rpc_stale"), generation: lease.generation - 1 })).rejects.toThrow(
    "stale RPC",
  )
  expect(sends).toBe(1)

  client.close(new Error("worker stopping"))
  await expect(inflight).rejects.toThrow("worker stopping")
})

test("🔴 a request with no deadline is named as an open phase while it waits, and listed as pending", async () => {
  const { StallLabel } = await import("@novaclaw/core/util/stall-label")
  const client = SessionWorkerClient.make({ lease, send: () => undefined })
  const waiting = client.request({ ...identity, type: "execution-cooperate", requestID: "rpc_cooperate" })
  expect(StallLabel.openPhaseLabels()).toContain("rpc execution-cooperate")
  expect(client.pendingTypes()).toEqual(["execution-cooperate"])
  client.close(new Error("worker stopping"))
  await expect(waiting).rejects.toThrow("worker stopping")
  expect(StallLabel.openPhaseLabels()).not.toContain("rpc execution-cooperate")
})

test("🔴 an interrupted wait is withdrawn on the worker and cancelled on the host, and its late reply is ignored", async () => {
  const { Effect, Fiber } = await import("effect")
  const { StallLabel } = await import("@novaclaw/core/util/stall-label")
  const { SessionWorkerCapabilities } = await import("./capabilities")
  const sent: Array<SessionWorkerClient.Request | SessionWorkerClient.Cancel> = []
  const client = SessionWorkerClient.make({ lease, send: (message) => sent.push(message) })
  const capabilities = SessionWorkerCapabilities.make({ lease, client })
  const waiting = Effect.runFork(
    Effect.promise((signal) => capabilities.awaitDeviceRevocation({ deviceKey: "gpu" }, signal)),
  )
  await Bun.sleep(5)
  expect(client.pendingTypes()).toEqual(["device-await-revocation"])
  expect(StallLabel.openPhaseLabels()).toContain("rpc device-await-revocation")
  await Effect.runPromise(Fiber.interrupt(waiting))
  expect(client.pendingTypes()).toEqual([])
  expect(StallLabel.openPhaseLabels()).not.toContain("rpc device-await-revocation")
  const request = sent.find((message) => message.type === "device-await-revocation")!
  expect(sent.at(-1)).toMatchObject({ type: "rpc-cancel", requestID: request.requestID })
  expect(client.accept({ ...identity, type: "device-revoked", requestID: request.requestID, revoked: false })).toBe(true)
  const next = client.request(publish("rpc_after_cancel"))
  client.accept({ ...identity, type: "event-published", requestID: "rpc_after_cancel", eventID: EventV2.ID.create() })
  expect((await next).type).toBe("event-published")
})

test("a request whose signal is already aborted is never sent", async () => {
  const sent: Array<SessionWorkerClient.Request | SessionWorkerClient.Cancel> = []
  const client = SessionWorkerClient.make({ lease, send: (message) => sent.push(message) })
  const aborted = new AbortController()
  aborted.abort()
  await expect(client.request(publish("rpc_aborted"), aborted.signal)).rejects.toThrow("cancelled")
  expect(sent).toHaveLength(0)
})
