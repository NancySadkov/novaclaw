import { expect, test } from "bun:test"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionWorkerClient } from "./client"
import { SessionWorkerCapabilities } from "./capabilities"

const lease = {
  sessionID: SessionSchema.ID.make("ses_worker_capabilities"),
  attemptID: "exe_worker_capabilities",
  generation: 2,
  ownerID: "host-test",
}
const identity = { version: 1 as const, ...lease }

test("stamps the fenced session identity onto interaction requests", async () => {  let client!: ReturnType<typeof SessionWorkerClient.make>
  let sent: SessionWorkerClient.Request | SessionWorkerClient.Cancel | undefined
  client = SessionWorkerClient.make({
    lease,
    send: (message) => {
      sent = message
      queueMicrotask(() => {
        client.accept({
          ...identity,
          type: "access-result",
          requestID: message.requestID,
          outcome: "allowed",
        })
      })
    },
  })
  const capabilities = SessionWorkerCapabilities.make({ lease, client })
  expect(capabilities.execution.fence).toEqual({ attemptID: lease.attemptID, generation: lease.generation })
  const reply = await capabilities.checkAccess({
    sessionID: SessionSchema.ID.make("ses_forged"),
    need: "read",
    subjects: ["C:/project/README.md"],
  })
  expect(reply.outcome).toBe("allowed")
  expect(sent?.sessionID).toBe(lease.sessionID)
  expect(sent?.type).toBe("access-check")
  if (sent?.type === "access-check") expect(sent.input.sessionID).toBe(lease.sessionID)
  await capabilities.accessFolders(undefined)
  expect(sent).toMatchObject({ type: "access-check", folders: true, input: { sessionID: lease.sessionID, subjects: [] } })
})

test("turns host rejection into a worker-visible error", async () => {
  let client!: ReturnType<typeof SessionWorkerClient.make>
  client = SessionWorkerClient.make({
    lease,
    send: (message) => {
      queueMicrotask(() => {
        client.accept({ ...identity, type: "device-rejected", requestID: message.requestID, error: "device offline" })
      })
    },
  })
  await expect(
    SessionWorkerCapabilities.make({ lease, client }).admitDevice({
      deviceKey: "provider/model",
      sessionClass: "interactive",
    }),
  ).rejects.toThrow("device offline")
})

test("device refresh crosses to the host without worker-supplied capacity", async () => {
  let sent: SessionWorkerClient.Request | SessionWorkerClient.Cancel | undefined
  const client = SessionWorkerClient.make({
    lease,
    send: (message) => {
      sent = message
      queueMicrotask(() => client.accept({
        ...identity,
        type: "device-refreshed",
        requestID: message.requestID,
      }))
    },
  })
  await SessionWorkerCapabilities.make({ lease, client }).refreshDevices()
  expect(sent).toMatchObject({ type: "device-refresh", sessionID: lease.sessionID })
  expect(sent).not.toHaveProperty("concurrency")
})

test("a scheduler object cannot overwrite the fenced session identity", async () => {
  let sent: SessionWorkerClient.Request | SessionWorkerClient.Cancel | undefined
  const client = SessionWorkerClient.make({
    lease,
    send: (message) => {
      sent = message
      queueMicrotask(() => client.accept({ ...identity, type: "device-admitted", requestID: message.requestID, admission: "granted" }))
    },
  })
  const forged = {
    sessionID: SessionSchema.ID.make("ses_forged"),
    deviceKey: "provider/model",
    sessionClass: "interactive" as const,
  }
  expect(await SessionWorkerCapabilities.make({ lease, client }).admitDevice(forged)).toBe("granted")
  expect(sent?.sessionID).toBe(lease.sessionID)
})

test("device scheduling facts cross the worker protocol intact", async () => {
  let sent: SessionWorkerClient.Request | SessionWorkerClient.Cancel | undefined
  const client = SessionWorkerClient.make({
    lease,
    send: (message) => {
      sent = message
      queueMicrotask(() => client.accept({ ...identity, type: "device-admitted", requestID: message.requestID, admission: "granted" }))
    },
  })
  await SessionWorkerCapabilities.make({ lease, client }).admitDevice({
    deviceKey: "spark",
    sessionClass: "sub-agent",
    concurrency: 7,
    locality: "lan",
  })
  expect(sent).toMatchObject({ type: "device-admit", deviceKey: "spark", concurrency: 7, locality: "lan" })
})

test("a prompt-processing credit is put on the wire, not silently dropped", async () => {
  let client!: ReturnType<typeof SessionWorkerClient.make>
  const sent: Array<SessionWorkerClient.Request | SessionWorkerClient.Cancel> = []
  client = SessionWorkerClient.make({
    lease,
    send: (message) => {
      sent.push(message)
      queueMicrotask(() => {
        client.accept({ ...identity, type: "device-reported", requestID: message.requestID })
      })
    },
  })
  const capabilities = SessionWorkerCapabilities.make({ lease, client })
  await capabilities.reportDevice({ deviceKey: "spark", costTokens: 1_200, prefillMs: 14_500 })

  expect(sent[0]).toMatchObject({
    type: "device-report",
    sessionID: lease.sessionID,
    deviceKey: "spark",
    costTokens: 1_200,
    prefillMs: 14_500,
  })
})
