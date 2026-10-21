import { describe, expect, test } from "bun:test"
import type { SessionMessage, SessionMessageAssistant } from "@novaclaw/sdk/v2"
import { groupToolRuns } from "./tool-runs"
import { foldFaultRuns } from "./fault-runs"

const target = "http://192.168.178.40:8010/v1/chat/completions"

const fault = (id: string, message = `HTTP transport failed (target ${target})`, extra = {}): SessionMessageAssistant =>
  ({
    id,
    type: "assistant",
    agent: "iris",
    model: { providerID: "test", id: "test" },
    content: [],
    finish: "error",
    error: { type: "unknown", message, _tag: "Transport", retryable: true },
    time: { created: 1, completed: 2 },
    ...extra,
  }) as SessionMessageAssistant

const folded = (messages: readonly SessionMessage[]) => foldFaultRuns(groupToolRuns(messages))

describe("foldFaultRuns", () => {
  test("consecutive identical faults become one run", () => {
    const rows = folded([fault("a1"), fault("a2"), fault("a3")])
    expect(rows.map((row) => row.kind)).toEqual(["faults"])
    const run = rows[0]!
    if (run.kind !== "faults") throw new Error("Missing fault run")
    expect(run.fragments.map((fragment) => fragment.message.id)).toEqual(["a1", "a2", "a3"])
    expect(run.key).toBe("f:a1")
  })

  test("a lone fault keeps the single-card render", () => {
    const rows = folded([fault("a1")])
    expect(rows.map((row) => row.kind)).toEqual(["assistant"])
  })

  test("a different endpoint stays ONE outage run — the address is named per attempt inside it", () => {
    const other = fault("a2", "HTTP transport failed (target http://127.0.0.1:1/v1/chat)")
    const rows = folded([fault("a1"), other, fault("a3")])
    expect(rows.map((row) => row.kind)).toEqual(["faults"])
    const run = rows[0]!
    if (run.kind !== "faults") throw new Error("Missing fault run")
    expect(run.fragments.map((fragment) => fragment.message.id)).toEqual(["a1", "a2", "a3"])
  })

  test("a rate limit and a transport failure are ONE outage, because they are one repair", () => {
    const rateLimited = fault("a2", "HTTP 429: Upstream request failed: Endpoint is unavailable.", {
      error: { type: "unknown", message: "HTTP 429", _tag: "RateLimit", retryable: true },
    })
    const rows = folded([fault("a1"), rateLimited])
    expect(rows.map((row) => row.kind)).toEqual(["faults"])
  })

  test("a different fault class is not folded together", () => {
    const auth = fault("a2", "HTTP 401 unauthorized", {
      error: { type: "unknown", message: "HTTP 401 unauthorized", _tag: "Authentication", retryable: false },
    })
    const rows = folded([fault("a1"), auth])
    expect(rows.map((row) => row.kind)).toEqual(["assistant", "assistant"])
  })

  test("a fault that carries streamed prose is never folded, so its content stays visible", () => {
    const withProse = fault("a1", `HTTP transport failed (target ${target})`, {
      content: [{ id: "t1", type: "text", text: "I was in the middle of an answer." }],
    })
    const rows = folded([withProse, fault("a2")])
    expect(rows.map((row) => row.kind)).toEqual(["assistant", "assistant"])
  })

  test("an interrupted turn is a divider, not a fault, and does not fold", () => {
    const interrupted = fault("a1", "Provider turn interrupted", {
      error: { type: "unknown", message: "Provider turn interrupted", _tag: "Interrupted" },
    })
    const rows = folded([interrupted, fault("a2")])
    expect(rows.map((row) => row.kind)).toEqual(["assistant", "assistant"])
  })

  test("a non-fault row breaks a run in two", () => {
    const notice = { id: "n1", type: "synthetic", text: "switching model", time: { created: 3 } } as SessionMessage
    const rows = folded([fault("a1"), notice, fault("a2")])
    expect(rows.map((row) => row.kind)).toEqual(["assistant", "message", "assistant"])
  })
})
