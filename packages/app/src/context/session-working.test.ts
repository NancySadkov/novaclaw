import { describe, expect, test } from "bun:test"
import type { SessionStatus } from "@novaclaw/sdk/v2/client"
import { isSessionWorking } from "./session-working"


const EXPECTED: Record<SessionStatus["type"], boolean> = {
  idle: false,
  busy: true,
  retry: true,
  waiting: false,
  exited: false,
}

const sample = (type: SessionStatus["type"]): SessionStatus => {
  if (type === "retry") return { type, attempt: 1, message: "retrying", next: Date.now() } as SessionStatus
  if (type === "waiting") return { type, message: "Waiting for input…", next: Date.now() } as SessionStatus
  return { type } as SessionStatus
}

describe("isSessionWorking", () => {
  test("answers for every member of the status union", () => {
    for (const [type, working] of Object.entries(EXPECTED))
      expect({ type, working: isSessionWorking(sample(type as SessionStatus["type"])) }).toEqual({ type, working })
  })

  test("an exited session is settled, not working", () => {
    expect(isSessionWorking(sample("exited"))).toBe(false)
  })

  test("the durable attempt overrides a stale busy status after accepted exit or Stop", () => {
    expect(isSessionWorking(sample("busy"), { state: "settled" })).toBe(false)
    expect(isSessionWorking(sample("retry"), { state: "interrupted" })).toBe(false)
    expect(isSessionWorking(sample("idle"), { state: "busy" })).toBe(true)
    expect(isSessionWorking(sample("idle"), { state: "recovering" })).toBe(true)
  })

  test("🔴 a stop still in flight outranks every settled reading — the spinner cannot clear first", () => {
    expect(isSessionWorking(sample("idle"), { state: "interrupted", stopping: true })).toBe(true)
    expect(isSessionWorking(sample("idle"), { state: "settled", stopping: true })).toBe(true)
    expect(isSessionWorking(sample("busy"), { state: "settled", stopping: true })).toBe(true)
    expect(isSessionWorking(sample("idle"), { state: "settled", stopping: false })).toBe(false)
  })

  test("an unknown or absent status is settled, not working", () => {
    expect(isSessionWorking(undefined)).toBe(false)
    expect(isSessionWorking({ type: "something-we-have-not-shipped" } as unknown as SessionStatus)).toBe(false)
  })

  test("the durable attempt does not make a parked session look busy", () => {
    expect(isSessionWorking(sample("waiting"), { state: "busy" })).toBe(false)
    expect(isSessionWorking(sample("waiting"), { state: "recovering" })).toBe(false)
    expect(isSessionWorking(sample("waiting"), { state: "interrupted", stopping: true })).toBe(true)
  })

  test('the guard actually bites — `!== "idle"` would disagree on the settled members', () => {
    const old = (status: SessionStatus | undefined) => (status?.type ?? "idle") !== "idle"
    const disagree = (Object.keys(EXPECTED) as SessionStatus["type"][]).filter(
      (type) => old(sample(type)) !== isSessionWorking(sample(type)),
    )
    expect(disagree).toEqual(["waiting", "exited"])
  })
})
