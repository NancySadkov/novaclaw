import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { ToolDeadline } from "@novaclaw/core/tool-deadline"
import { RPC_DEADLINE_MS } from "../../src/session-worker/client"
import { HEARTBEAT_TIMEOUT_MS } from "../../src/session-worker/supervisor"


const here = import.meta.dir
const read = (relative: string) => readFileSync(path.resolve(here, relative), "utf8")
const supervisorSource = read("../../src/session-worker/supervisor.ts")
const executionSource = read("../../src/session-worker/execution.ts")

test("the host heartbeat bound matches the client's own transport deadline", () => {
  expect(HEARTBEAT_TIMEOUT_MS).toBe(RPC_DEADLINE_MS)
})

test("the heartbeat bound is strictly under the officer's tool ceiling", () => {
  expect(HEARTBEAT_TIMEOUT_MS).toBeLessThan(ToolDeadline.DEFAULT_MAX_TOOL_TIMEOUT_MS)
})

test("the supervisor takes the heartbeat constant as its default", () => {
  expect(supervisorSource).toMatch(/const heartbeatTimeoutMs = input\.heartbeatTimeoutMs \?\? HEARTBEAT_TIMEOUT_MS/)
})

test("the worker spawn no longer borrows the officer's tool ceiling for the heartbeat", () => {
  expect(executionSource).not.toMatch(/heartbeatTimeoutMs/)
})

test("the ratchets above are not vacuous", () => {
  const oldDefault = "const heartbeatTimeoutMs = input.heartbeatTimeoutMs ?? ToolDeadline.DEFAULT_MAX_TOOL_TIMEOUT_MS"
  const oldSpawn = "heartbeatTimeoutMs: maxToolTimeoutMs,"
  expect(/const heartbeatTimeoutMs = input\.heartbeatTimeoutMs \?\? HEARTBEAT_TIMEOUT_MS/.test(oldDefault)).toBe(false)
  expect(/heartbeatTimeoutMs/.test(oldSpawn)).toBe(true)
})
