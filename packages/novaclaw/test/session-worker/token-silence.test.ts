import { expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { EventV2 } from "@novaclaw/core/event"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { spawn } from "../../src/session-worker/supervisor"


const fixture = path.resolve(import.meta.dir, "../fixtures/session-worker.ts")
const lease = {
  sessionID: SessionSchema.ID.make("ses_token_silence"),
  attemptID: "exe_token_silence",
  generation: 1,
  ownerID: "host-test",
}

const run = (mode: string) => spawn({
  command: [process.execPath, fixture, mode],
  lease,
  directory: process.cwd(),
  force: false,
  startupTimeoutMs: 8_000,
  heartbeatTimeoutMs: 2_000,
  onExecutionRequest: async (message) => ({
    version: 1,
    type: "execution-result",
    sessionID: message.sessionID,
    attemptID: message.attemptID,
    generation: message.generation,
    requestID: message.requestID,
    outcome: "applied",
  }),
  onPublishEvent: async (message) => ({
    version: 1,
    type: "event-published",
    sessionID: message.sessionID,
    attemptID: message.attemptID,
    generation: message.generation,
    requestID: message.requestID,
    eventID: EventV2.ID.create(),
  }),
})

const settledWithin = async (promise: Promise<unknown>, ms: number): Promise<{ settled: boolean; value?: unknown }> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const value = await Promise.race([
      promise.then((value) => ({ settled: true as const, value })),
      new Promise<{ settled: false }>((resolve) => {
        timer = setTimeout(() => resolve({ settled: false }), ms)
      }),
    ])
    return value
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

test("a beating worker with a started-but-silent provider is NOT reaped", async () => {
  const worker = run("silent-provider")
  const early = await settledWithin(worker.result, 900)
  expect(early.settled).toBe(false)
  expect(await worker.interrupt()).toEqual({ type: "interrupted" })
}, 15_000)

test("a published token still flows, and a settled provider still settles", async () => {
  expect(await run("token-provider").result).toEqual({ type: "settled" })
}, 10_000)

test("a settled provider is not timed out while later work continues", async () => {
  expect(await run("settled-provider").result).toEqual({ type: "settled" })
}, 10_000)

test("no host-side token-silence reap exists to regress to", () => {
  const source = fs.readFileSync(path.resolve(import.meta.dir, "../../src/session-worker/supervisor.ts"), "utf8")
  expect(source).not.toContain("no-token-timeout")
  expect(source).not.toContain("tokenSilenceTimeoutMs")
  expect(source).not.toContain("providerActive")
})
