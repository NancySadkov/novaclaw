import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { LLMEvent } from "@novaclaw/llm"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionTable } from "@novaclaw/core/session/sql"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeAndStop } from "./fixture/runner-harness"


const REPORTED_USAGE = {
  inputTokens: 1_000,
  outputTokens: 200,
  reasoningTokens: 40,
  nonCachedInputTokens: 900,
  cacheReadInputTokens: 100,
} as const

const usageRow = Effect.gen(function* () {
  const { db } = yield* Database.Service
  const row = yield* db
    .select({
      input: SessionTable.tokens_input,
      output: SessionTable.tokens_output,
      reasoning: SessionTable.tokens_reasoning,
      cacheRead: SessionTable.tokens_cache_read,
      cacheWrite: SessionTable.tokens_cache_write,
    })
    .from(SessionTable)
    .where(eq(SessionTable.id, HARNESS_SESSION))
    .get()
    .pipe(Effect.orDie)
  return row
})

const promptThen = (text: string) =>
  Effect.gen(function* () {
    const session = yield* SessionV2.Service
    yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text }), resume: false })
    yield* resumeAndStop()
    return { context: yield* session.context(HARNESS_SESSION), usage: yield* usageRow }
  })

describe("A18.3 — usage spent before a provider error", () => {
  test("a step-finish carrying REAL usage is discarded when a provider error follows it", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.textStart({ id: "partial" }),
          LLMEvent.textDelta({ id: "partial", text: "Here is what I found" }),
          LLMEvent.textEnd({ id: "partial" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop", usage: REPORTED_USAGE }),
          LLMEvent.providerError({ message: "Upstream connection reset" }),
        ],
      ],
    })

    const { context, usage } = await drive(harness, promptThen("Spend tokens then fail"), "A18.3 — usage then error")

    expect(harness.requests, "a provider error must not be retried into a second turn").toHaveLength(1)
    expect(usage).toEqual({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    expect(context).toMatchObject([
      { type: "user", text: "Spend tokens then fail" },
      { type: "assistant", finish: "error", error: { type: "unknown", message: "Upstream connection reset" } },
    ])
  }, 60_000)

  test("a severed stream with no usage frame records nothing either — including the text it did emit", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.textStart({ id: "partial" }),
          LLMEvent.textDelta({ id: "partial", text: "Halfway through the ans" }),
          LLMEvent.providerError({ message: "Upstream connection reset" }),
        ],
      ],
    })

    const { context, usage } = await drive(harness, promptThen("Cut me off"), "A18.3 — severed mid-stream")

    expect(harness.requests).toHaveLength(1)
    expect(context).toMatchObject([
      { type: "user", text: "Cut me off" },
      { type: "assistant", finish: "error" },
    ])
    expect(usage).toEqual({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
  }, 60_000)

  test("the SAME usage IS recorded when no provider error follows (control)", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.textStart({ id: "whole" }),
          LLMEvent.textDelta({ id: "whole", text: "Here is what I found" }),
          LLMEvent.textEnd({ id: "whole" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop", usage: REPORTED_USAGE }),
          LLMEvent.finish({ reason: "stop" }),
        ],
      ],
    })

    const { usage } = await drive(harness, promptThen("Spend tokens and succeed"), "A18.3 — control")

    expect(usage).toEqual({ input: 900, output: 160, reasoning: 40, cacheRead: 100, cacheWrite: 0 })
  }, 60_000)

  test("a successful turn that reports no usage leaves the counters at zero (control)", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("plain", "Done.")] })

    const { usage } = await drive(harness, promptThen("No usage reported"), "A18.3 — zero control")

    expect(usage).toEqual({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
  }, 60_000)
})
