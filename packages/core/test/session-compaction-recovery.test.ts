import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Duration, Effect, Fiber, Stream } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { LLM, LLMEvent, Message, Model, SystemPart, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { ProviderDispatch } from "@novaclaw/core/session/runner/provider-dispatch"
import { PromptEstimate } from "@novaclaw/core/session/runner/prompt-estimate"
import { toLLMMessages } from "@novaclaw/core/session/runner/to-llm-message"

const user = (text: string) => ({ type: "user", text })
const checkpoint = (summary: string, recent: string, window = 1_048_576) => ({
  type: "compaction",
  summary,
  recent,
  metadata: { "compaction.window": window },
})
async function compact(input: {
  context?: number
  messages: unknown[]
  requestMessages?: unknown[]
  answer?: string
  answers?: ReadonlyArray<string | undefined>
  onSummaryFailure?: "retry" | "stop"
  request?: LLMRequest
  scratchFolder?: string
  unbounded?: boolean
  chunkSize?: number
  reasoning?: boolean
  hang?: boolean
  settleWithin?: number
}) {
  const context = input.context ?? 32_768
  const model = Model.make({
    id: "recovery",
    provider: "test",
    route: OpenAIChat.route.with({ limits: { context, output: 32_768 } }),
  })
  const requests: LLMRequest[] = []
  let deltas = 0
  let started: any
  let ended: any
  const retries: SessionCompaction.SummaryRetry[] = []
  const compactor = SessionCompaction.make({
    events: {
      publish: (definition: any, data: any, options: any) =>
        Effect.sync(() => {
          if (definition.type === "session.next.compaction.started") started = { ...data, metadata: options?.metadata }
          if (definition.type === "session.next.compaction.ended") ended = { ...data, metadata: options?.metadata }
        }),
    } as never,
    llm: {
      stream: (request) => {
        requests.push(request)
        const answer =
          input.answers === undefined
            ? input.answer
            : input.answers[Math.min(requests.length, input.answers.length) - 1]
        if (input.hang) return Stream.never
        if (input.unbounded)
          return Stream.fromIterable<LLMEvent>(
            (function* () {
              while (true) {
                deltas++
                const delta = { id: "unbounded", text: "ignored output limit ".repeat(100) }
                yield input.reasoning ? LLMEvent.reasoningDelta(delta) : LLMEvent.textDelta(delta)
              }
            })(),
            { chunkSize: input.chunkSize ?? 1 },
          )
        return Stream.fromIterable<LLMEvent>(
          answer === undefined
            ? [LLMEvent.providerError({ message: "provider offline" })]
            : [
                LLMEvent.textDelta({ id: "summary", text: answer }),
                LLMEvent.stepFinish({ index: 0, reason: "stop" }),
              ],
        )
      },
    },
    prefixHash: () => Effect.succeed("a".repeat(64)),
  })
  const request =
    input.request ??
    LLM.request({
      model,
      system: [SystemPart.make("System rules. ".repeat(300))],
      messages: input.requestMessages ? toLLMMessages(input.requestMessages as never, model) : [],
      tools: [],
    })
  const cycle = compactor.compactAfterOverflow({
    sessionID: "ses_recovery" as never,
    model,
    request,
    entries: input.messages.map((message, i) => ({ seq: i + 1, message })) as never,
    scratchFolder: input.scratchFolder,
    onSummaryFailure: (retry) =>
      Effect.sync(() => {
        retries.push(retry)
        return input.onSummaryFailure ?? "stop"
      }),
  })
  const bounded =
    input.settleWithin === undefined ? cycle : cycle.pipe(Effect.timeout(Duration.millis(input.settleWithin)))
  const clocked =
    input.onSummaryFailure !== "retry"
      ? bounded
      : Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(bounded)
          for (let tick = 0; tick < 40 && fiber.pollUnsafe() === undefined; tick += 1) {
            yield* Effect.yieldNow
            yield* TestClock.adjust(Duration.minutes(31))
          }
          return yield* Fiber.join(fiber)
        }).pipe(Effect.provide(TestClock.layer()))
  const compacted = await Effect.runPromise(clocked).catch((error: unknown) => {
    if (input.settleWithin === undefined) throw error
    return error
  })
  const overlay =
    ended === undefined ? undefined : { ...ended, type: "compaction", id: ended.messageID, summary: ended.text }
  return { compacted, started, ended, overlay, retries, requests, model, request, deltas }
}

for (let context = 4096; context <= 1_048_576; context *= 2) {
  test(`${context}: an offline summarizer commits nothing and asks for the summary again`, async () => {
    const run = await compact({
      context,
      messages: [user("older evidence ".repeat(Math.ceil(context / 3))), user("NEWEST_USER_REQUEST")],
    })
    expect(run.compacted).toBe(false)
    expect(run.retries).toEqual([{ failure: "provider-error", attempt: 1, retryInMs: 5_000 }])
    expect(run.ended.failure).toBe("provider-error")
    expect(run.ended.text).toBe("")
    expect(run.ended.recent).toBe("")
  }, 30_000)

  for (const recovered of [false, true])
    test(`${context}: ${recovered ? "a summary after a failed attempt" : "a summary"} leaves room for the next turn`, async () => {
      const answer = "Continue the newest user request using the saved evidence."
      const run = await compact({
        context,
        messages: [user("older evidence ".repeat(Math.ceil(context / 3))), user("NEWEST_USER_REQUEST")],
        ...(recovered ? { answers: [undefined, answer], onSummaryFailure: "retry" as const } : { answer }),
      })
      expect(run.compacted).toBe(true)
      expect(run.ended.failure).toBeUndefined()
      expect(run.ended.text).toContain(answer)
      expect(run.retries.map((retry) => retry.failure)).toEqual(recovered ? ["provider-error"] : [])
      expect(run.ended.recent).toContain("NEWEST_USER_REQUEST")
      expect(run.ended.metadata["compaction.after.tokens"]).toBeLessThanOrEqual(context)
      for (const request of run.requests)
        expect(PromptEstimate.whole(request) + request.generation!.maxTokens!).toBeLessThanOrEqual(context)
      const rebuilt = LLM.request({
        model: run.model,
        system: run.request.system,
        messages: [...toLLMMessages([run.overlay], run.model), Message.user("Continue.")],
        tools: [],
      })
      const packed = ProviderDispatch.prepare({ request: rebuilt, contextSize: context, promptCacheKey: "test" })
      expect(packed.packed.fits).toBe(true)
      expect(packed.packed.repaired).toBe(0)
      expect(packed.request.system).toEqual(rebuilt.system)
      expect(PromptEstimate.withMargin(PromptEstimate.unsupported(packed.request))).toBeLessThan(
        context - packed.request.generation!.maxTokens!,
      )
    }, 30_000)
}

test("a checkpoint alone can shrink from 1M to 4K, and the new fold carries a model summary", async () => {
  const run = await compact({
    context: 4096,
    answer: "Summary of the older checkpoint.",
    messages: [checkpoint("older summary ".repeat(16_000), "old recent ".repeat(8000) + "LATEST_FACT")],
  })
  expect(run.compacted).toBe(true)
  expect(run.requests.length).toBeGreaterThan(0)
  expect(run.ended.text).toContain("Summary of the older checkpoint.")
  expect(run.ended.recent).toContain("LATEST_FACT")
})

test("an inflated answer is accepted like any other, and the tail is restored", async () => {
  const run = await compact({
    messages: [user("Original user goal. ".repeat(30))],
    answer: "invented expansion ".repeat(100),
  })
  expect(run.compacted).toBe(true)
  expect(run.ended.text).toContain("invented expansion")
  expect(run.ended.recent).toContain("Original user goal")
})

test("the summarizer reads the officer's live request, and the evicted head survives in the transcript", async () => {
  const model = Model.make({
    id: "test",
    provider: "test",
    route: OpenAIChat.route.with({ limits: { context: 32768, output: 4096 } }),
  })
  const run = await compact({
    messages: [user("CRITICAL_OLD_INSTRUCTION " + "history ".repeat(2000)), user("latest question")],
    request: LLM.request({ model, messages: [Message.user("latest question")], tools: [] }),
    answer: "Preserve the critical instruction.",
  })
  const prompt = JSON.stringify(run.requests[0]?.messages)
  expect(prompt).toContain("latest question")
  expect(prompt).not.toContain("CRITICAL_OLD_INSTRUCTION")
  expect(run.ended.prefixSeq).toBe(2)
})

test("the folded-chat archive contains prior recent context and complete tool output", async () => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "compaction-recovery-"))
  try {
    const run = await compact({
      context: 4096,
      scratchFolder: scratch,
      answer: "Summary of the archived work.",
      messages: [
        checkpoint("PREVIOUS_SUMMARY", "PREVIOUS_RECENT"),
        { type: "shell", command: "test", output: "full output ".repeat(4000) + "TOOL_OUTPUT_END" },
        user("latest request"),
      ],
    })
    expect(run.compacted).toBe(true)
    const archive = await fs.readFile(run.ended.metadata["compaction.folded.file"], "utf8")
    for (const marker of ["PREVIOUS_SUMMARY", "PREVIOUS_RECENT", "TOOL_OUTPUT_END"]) expect(archive).toContain(marker)
  } finally {
    await fs.rm(scratch, { recursive: true, force: true })
  }
})

test("a provider that ignores output limits is cut at the ceiling and still folds", async () => {
  const run = await compact({ context: 4096, messages: [user("history ".repeat(4000))], unbounded: true })
  expect(run.compacted).toBe(true)
  expect(run.requests.length).toBeGreaterThan(0)
  expect(run.ended.text.length).toBeGreaterThan(0)
})

test("batched output cannot bypass the streaming ceiling", async () => {
  const run = await compact({
    context: 4096,
    messages: [user("history ".repeat(4000))],
    unbounded: true,
    chunkSize: 128,
  })
  expect(run.compacted).toBe(true)
  expect(run.deltas % 128).toBe(0)
})

test("with thinking closed in the prompt, a reply the server files as reasoning is the summary", async () => {
  const run = await compact({
    context: 4096,
    messages: [user("history ".repeat(4000))],
    unbounded: true,
    reasoning: true,
  })
  expect(run.compacted).toBe(true)
  expect(run.requests[0]?.http?.body?.["chat_template_kwargs"]).toBeUndefined()
  expect(run.requests[0]?.http?.body).toMatchObject({ continue_final_message: true })
  expect(run.ended.text).toContain("ignored output limit")
})

test("the summarizer reads the officer's own anchored prefix, and it fits the window", async () => {
  const messages = [
    checkpoint("ANCHORED_CRITICAL_FACT", "prior recent", 65_536),
    user("new evidence ".repeat(3000) + "LATEST_FACT"),
  ]
  const run = await compact({
    context: 65_536,
    messages,
    requestMessages: messages,
    answer: "Preserve the anchored fact and continue.",
  })
  expect(run.ended.text).toContain("Preserve the anchored fact")
  const evidence = JSON.stringify(run.requests[0]?.messages)
  expect(evidence).toContain("ANCHORED_CRITICAL_FACT")
  expect(run.ended.recent).toContain("LATEST_FACT")
  expect(PromptEstimate.whole(run.requests[0]!)).toBeLessThanOrEqual(
    65_536 - run.requests[0]!.generation!.maxTokens!,
  )
})

test("an interrupted compaction settles its audit row instead of leaving it running", async () => {
  const run = await compact({
    context: 4096,
    messages: [user("history ".repeat(4000))],
    hang: true,
    settleWithin: 40,
  })
  expect(run.started?.messageID).toBeDefined()
  expect(run.ended?.messageID).toBe(run.started.messageID)
  expect(run.ended.failure).toBe("interrupted")
  expect(run.ended.text).toBe("")
  expect(run.ended.recent).toBe("")
  expect(run.ended.prefixSeq).toBe(1)
  expect(run.ended.prefixHash).toBe("a".repeat(64))
  expect(run.compacted).not.toBe(true)
})

test("a compaction that settles normally still publishes exactly one terminal event", async () => {
  const run = await compact({ context: 4096, messages: [user("history ".repeat(4000))], answer: "Summary." })
  expect(run.started?.messageID).toBeDefined()
  expect(run.ended.messageID).toBe(run.started.messageID)
  expect(run.ended.failure).toBeUndefined()
  expect(run.compacted).toBe(true)
})

test("a decline before the start stays silent — the finalizer settles nothing it did not start", async () => {
  const run = await compact({ context: 4096, messages: [] })
  expect(run.started).toBeUndefined()
  expect(run.ended).toBeUndefined()
  expect(run.compacted).toBe(false)
})
