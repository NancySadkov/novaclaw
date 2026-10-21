import { expect, test } from "bun:test"
import { DateTime } from "effect"
import { SessionMessage } from "../message"
import { isOutage, OUTAGE_PREFIX } from "../notice"
import { isOutageError, toLLMMessages } from "./to-llm-message"

test("an unanswered-message reminder reaches the model as a nudge tool result", () => {
  const reminder = SessionMessage.Synthetic.make({
    id: SessionMessage.ID.make("msg_stall_aris_theron"),
    sessionID: "ses_aris" as never,
    type: "synthetic",
    text: "The message to theron is still unanswered.",
    time: { created: DateTime.makeUnsafe(1) },
  })
  const lowered = toLLMMessages([reminder], { id: "qwen", providerID: "local" } as never)
  expect(lowered.map((message) => message.role)).toEqual(["assistant", "tool"])
  expect(JSON.stringify(lowered)).toContain("The message to theron is still unanswered.")
  expect(JSON.stringify(lowered)).not.toContain("[Automated NovaClaw check")
})

test("a model-outage notice never reaches the prompt: transcript-only, folded in the UI", () => {
  expect(isOutage(`${OUTAGE_PREFIX}abc123`)).toBe(true)
  expect(isOutage("msg_stall_aris_theron")).toBe(false)
  expect(isOutage("msg_aris_regular")).toBe(false)
  const outage = SessionMessage.Synthetic.make({
    id: SessionMessage.ID.make(`${OUTAGE_PREFIX}abc123`),
    sessionID: "ses_aris" as never,
    type: "synthetic",
    text: "This turn ran on `flash`. Your assigned model `big` could not be reached, so the harness is retrying it in the background and will return to it when it answers.",
    time: { created: DateTime.makeUnsafe(1) },
  })
  expect(toLLMMessages([outage], { id: "qwen", providerID: "local" } as never)).toEqual([])
})

test("an ordinary synthetic notice still reaches the prompt (outage carve-out is narrow)", () => {
  const ordinary = SessionMessage.Synthetic.make({
    id: SessionMessage.ID.make("msg_aris_ordinary"),
    sessionID: "ses_aris" as never,
    type: "synthetic",
    text: "Routine harness note the agent should still read.",
    time: { created: DateTime.makeUnsafe(1) },
  })
  const lowered = toLLMMessages([ordinary], { id: "qwen", providerID: "local" } as never)
  expect(lowered.length).toBeGreaterThan(0)
  expect(JSON.stringify(lowered)).toContain("Routine harness note")
})

test("an outage-class assistant failure is not replayed into the next prompt", () => {
  expect(isOutageError({ _tag: "ProviderInternal", message: "Upstream request failed: Endpoint is unavailable." })).toBe(
    true,
  )
  expect(isOutageError({ _tag: "Transport", message: "fetch failed" })).toBe(true)
  expect(isOutageError({ _tag: "RateLimit", message: "429" })).toBe(true)
  expect(isOutageError({ _tag: "InvalidRequest", message: "bad request" })).toBe(false)
  expect(isOutageError({ _tag: "ToolFailure", message: "command exited 1" })).toBe(false)
  const failed = SessionMessage.Assistant.make({
    id: SessionMessage.ID.make("msg_aris_failed"),
    type: "assistant",
    agent: "aris",
    model: { providerID: "local", id: "qwen" } as never,
    content: [],
    error: { type: "unknown", message: "Provider request failed with HTTP 429: Upstream request failed: Endpoint is unavailable.", _tag: "ProviderInternal" },
    time: { created: DateTime.makeUnsafe(1) },
  })
  const lowered = toLLMMessages([failed], { id: "qwen", providerID: "local" } as never)
  expect(JSON.stringify(lowered)).not.toContain("Previous turn failed")
  expect(JSON.stringify(lowered)).not.toContain("Endpoint is unavailable")
})

test("a non-outage assistant failure still replays so the agent can act on it", () => {
  const failed = SessionMessage.Assistant.make({
    id: SessionMessage.ID.make("msg_aris_failed2"),
    type: "assistant",
    agent: "aris",
    model: { providerID: "local", id: "qwen" } as never,
    content: [],
    error: { type: "unknown", message: "bad request: unknown field", _tag: "InvalidRequest" },
    time: { created: DateTime.makeUnsafe(1) },
  })
  const lowered = toLLMMessages([failed], { id: "qwen", providerID: "local" } as never)
  expect(JSON.stringify(lowered)).toContain("Previous turn failed")
})
