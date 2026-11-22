
import { describe, expect, test } from "bun:test"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { packRequest } from "@novaclaw/core/session/runner/context-pack"
import type { PromptEstimate } from "@novaclaw/core/session/runner/prompt-estimate"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import type { EventV2 } from "@novaclaw/core/event"
import type { SessionMessage } from "@novaclaw/core/session/message"
import type { SessionSchema } from "@novaclaw/core/session/schema"
import { LLM, LLMEvent, Message, Model, SystemPart, type FinishReason, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { Effect, Fiber, Stream } from "effect"

const user = (text: string): SessionMessage.Message => ({ type: "user", text }) as unknown as SessionMessage.Message
const assistant = (text: string): SessionMessage.Message =>
  ({ type: "assistant", content: [{ type: "text", text }] }) as unknown as SessionMessage.Message
const compactionMessage = (summary: string, recent: string): SessionMessage.Message =>
  ({ type: "compaction", reason: "auto", summary, recent }) as unknown as SessionMessage.Message
const entries = (...messages: SessionMessage.Message[]): SessionCompaction.Entry[] =>
  messages.map((message, seq) => ({ seq, message }))

const sessionID = "ses_decline_test" as unknown as SessionSchema.ID

const routed = (limits: { readonly context?: number; readonly output?: number }) =>
  Model.make({ id: "decline-test", provider: "test", route: OpenAIChat.route.with({ limits }) })

type Answer = {
  readonly text: string
  readonly reason: FinishReason
  readonly fail?: boolean
}

const drive = async (input: {
  readonly model: Model
  readonly entries: SessionCompaction.Entry[]
  readonly answers?: readonly Answer[]
  readonly auto?: boolean
  readonly keepTokens?: number
  readonly through?: "overflow" | "ifNeeded"
  readonly promptEstimate?: PromptEstimate.Result
  readonly prefixCacheRetentionTokens?: number
  readonly threshold?: number
  readonly request?: LLMRequest
}) => {
  const requests: LLMRequest[] = []
  const published: string[] = []
  const ended: { readonly data: unknown; readonly metadata: Record<string, any> | undefined }[] = []
  const declines: SessionCompaction.DeclineReason[] = []
  const retries: SessionCompaction.SummaryRetry[] = []
  const answers = input.answers ?? [{ text: "## Goal\n- folded", reason: "stop" as const }]
  let index = 0
  const compactor = SessionCompaction.make({
    events: {
      publish: (definition: { type: string }, data: unknown, options?: { metadata?: unknown }) =>
        Effect.sync(() => {
          published.push(definition.type)
          if (definition.type === "session.next.compaction.ended")
            ended.push({ data, metadata: options?.metadata as Record<string, any> | undefined })
        }),
    } as unknown as EventV2.Interface,
    llm: {
      stream: (request: LLMRequest) => {
        requests.push(request)
        const answer = answers[index++]
        if (answer === undefined || answer.fail)
          return Stream.fromIterable([LLMEvent.providerError({ message: "summarizer down" })])
        return Stream.fromIterable([
          LLMEvent.textDelta({ id: `summary-${index}`, text: answer.text }),
          LLMEvent.stepFinish({ index: 0, reason: answer.reason }),
        ])
      },
    } as never,
    override: {
      keep: { tokens: input.keepTokens ?? 8 },
      ...(input.auto === false ? { auto: false } : {}),
      ...(input.threshold === undefined ? {} : { threshold: input.threshold }),
    } as never,
    prefixHash: () => Effect.succeed("0".repeat(64)),
  })
  const call = {
    sessionID,
    entries: input.entries,
    model: input.model,
    request: input.request ?? LLM.request({ model: input.model, messages: [], tools: [] }),
    promptEstimate: input.promptEstimate,
    prefixCacheRetentionTokens: input.prefixCacheRetentionTokens,
    onDecline: (reason: SessionCompaction.DeclineReason) => {
      declines.push(reason)
    },
    onSummaryFailure: (retry: SessionCompaction.SummaryRetry) =>
      Effect.sync(() => {
        retries.push(retry)
        return "stop" as const
      }),
  }
  const compacted = await Effect.runPromise(
    input.through === "ifNeeded" ? compactor.compactIfNeeded(call) : compactor.compactAfterOverflow(call, "manual"),
  )
  const prompt = (requests[0]?.messages ?? [])
    .flatMap((message) => message.content.map((part) => ("text" in part ? part.text : "")))
    .join("\n")
  return { compacted, declines, published, ended, prompt, requests, retries }
}

const EVERY_REASON = [
  "context-window-unknown",
  "auto-disabled",
  "under-threshold",
  "unanchored-estimate",
  "nothing-to-fold",
  "no-room",
] as const
type Listed = (typeof EVERY_REASON)[number]
const _everyReasonIsListed: [Exclude<SessionCompaction.DeclineReason, Listed>] extends [never]
  ? true
  : ["add this reason to EVERY_REASON", Exclude<SessionCompaction.DeclineReason, Listed>] = true
void _everyReasonIsListed

describe("declineNotice — the sentence a user reads must be the branch that fired", () => {
  test("every reason has its own non-empty sentence", async () => {
    const sentences = EVERY_REASON.map((reason) => SessionCompaction.declineNotice(reason))
    for (const sentence of sentences) expect(sentence.length).toBeGreaterThan(20)
    expect(new Set(sentences).size).toBe(EVERY_REASON.length - 1)
  })

  test("only the two size-down reasons say the conversation is small enough", async () => {
    const claiming = EVERY_REASON.filter((reason) => SessionCompaction.declineNotice(reason).includes("small enough"))
    expect([...claiming].sort()).toEqual(["nothing-to-fold", "under-threshold"])
  })
})

describe("every decline names itself", () => {
  test("a route with no context window", async () => {
    const run = await drive({ model: routed({}), entries: entries(user("hello")) })
    expect(run.compacted).toBe(false)
    expect(run.declines).toEqual(["context-window-unknown"])
  })

  test("nothing to fold", async () => {
    const run = await drive({ model: routed({ context: 200_000, output: 4_096 }), entries: [] })
    expect(run.compacted).toBe(false)
    expect(run.declines).toEqual(["nothing-to-fold"])
  })

  test("a previous checkpoint can fold even when the new head is empty", async () => {
    const run = await drive({
      model: routed({ context: 4_000, output: 4_096 }),
      entries: entries(
        compactionMessage("previous summary ".repeat(300), "previous tail"),
        user("hi"),
        assistant("ok"),
      ),
      through: "ifNeeded",
      promptEstimate: {
        heuristicTokens: 5_000,
        estimatedTokens: 5_000,
        correctionTokens: 0,
        marginTokens: 0,
        deltaTokens: 0,
        growth: 0,
        confidence: "anchored",
        fallback: "none",
        anchorReportedTokens: 0,
        anchorHeuristicTokens: 0,
      },
    })
    expect(run.compacted).toBe(true)
    expect(run.declines).toEqual([])
    expect(run.requests.length).toBeGreaterThan(0)
    expect(run.ended[0]?.data).toMatchObject({ text: "## Goal\n- folded" })
  })

  test("an impossible four-token window declines as no-room before it starts, folding nothing", async () => {
    const run = await drive({
      model: routed({ context: 4, output: 4_096 }),
      entries: entries(user(`old ${"detail ".repeat(200)}`), assistant("done"), user("new"), assistant("ok")),
    })
    expect(run.compacted).toBe(false)
    expect(run.declines).toEqual(["no-room"])
    expect(run.ended).toHaveLength(0)
    expect(run.requests).toHaveLength(0)
  })

  test("a summarizer that never answers commits nothing and is asked again", async () => {
    const run = await drive({
      model: routed({ context: 200_000, output: 4_096 }),
      entries: entries(user(`old ${"detail ".repeat(200)}`), assistant("done"), user("new"), assistant("ok")),
      answers: [{ text: "", reason: "error", fail: true }],
    })
    expect(run.compacted).toBe(false)
    expect(run.declines).toEqual([])
    expect(run.retries).toEqual([{ failure: "provider-error", attempt: 1, retryInMs: 5_000 }])
    expect(run.ended).toHaveLength(1)
    expect(run.ended[0]?.data).toMatchObject({ text: "", recent: "", failure: "provider-error" })
  })

  test("an empty answer is a failure, never a fold", async () => {
    const run = await drive({
      model: routed({ context: 200_000, output: 4_096 }),
      entries: entries(user(`old ${"detail ".repeat(200)}`), assistant("done"), user("new"), assistant("ok")),
      answers: [{ text: "   ", reason: "stop" }],
    })
    expect(run.compacted).toBe(false)
    expect(run.retries.map((retry) => retry.failure)).toEqual(["empty-answer"])
    expect(run.ended[0]?.data).toMatchObject({ text: "", failure: "empty-answer" })
  })

  test("🔴 the officer's threshold is the percentage the trigger actually uses", async () => {
    const estimate: PromptEstimate.Result = {
      heuristicTokens: 145_000,
      estimatedTokens: 145_000,
      correctionTokens: 0,
      marginTokens: 0,
      deltaTokens: 0,
      growth: 0,
      confidence: "anchored",
      fallback: "none",
      anchorReportedTokens: 0,
      anchorHeuristicTokens: 0,
    }
    const folded = entries(user(`old ${"detail ".repeat(200)}`), assistant("done"), user("new"), assistant("ok"))

    const byDefault = await drive({
      model: routed({ context: 200_000, output: 4_096 }),
      entries: folded,
      through: "ifNeeded",
      promptEstimate: estimate,
    })
    const byOfficer = await drive({
      model: routed({ context: 200_000, output: 4_096 }),
      entries: folded,
      through: "ifNeeded",
      promptEstimate: estimate,
      threshold: 70,
    })

    expect(byDefault.declines, "145k of a 200k window is under the default 100%").toEqual(["under-threshold"])
    expect(byOfficer.compacted, "the same conversation folds at the 70% its officer chose").toBe(true)
  })

  test("an over-threshold call compacts with a summary", async () => {
    const run = await drive({
      model: routed({ context: 200_000, output: 4_096 }),
      entries: entries(user(`old ${"detail ".repeat(200)}`), assistant("done"), user("new"), assistant("ok")),
      through: "ifNeeded",
      answers: [{ text: "## Goal\n- fold it", reason: "stop" }],
      promptEstimate: {
        heuristicTokens: 300_000,
        estimatedTokens: 300_000,
        correctionTokens: 0,
        marginTokens: 0,
        deltaTokens: 0,
        growth: 0,
        confidence: "anchored",
        fallback: "none",
        anchorReportedTokens: 0,
        anchorHeuristicTokens: 0,
      },
    })
    expect(run.compacted).toBe(true)
    expect(run.requests.length).toBeGreaterThan(0)
  })

  test("an answer of any finish reason is used, never re-judged", async () => {
    const run = await drive({
      model: routed({ context: 200_000, output: 4_096 }),
      entries: entries(user(`old ${"detail ".repeat(200)}`), assistant("done"), user("new"), assistant("ok")),
      answers: [{ text: "## Goal\n- keep going", reason: "content-filter" }],
    })
    expect(run.compacted).toBe(true)
    expect(run.declines).toEqual([])
    expect(run.ended[0]?.data).toMatchObject({ text: "## Goal\n- keep going" })
  })

  test("the automatic trigger's own exits report through the same channel", async () => {
    const off = await drive({
      model: routed({ context: 200_000, output: 4_096 }),
      entries: entries(user("hello")),
      auto: false,
      through: "ifNeeded",
    })
    expect(off.declines).toEqual(["auto-disabled"])
    const under = await drive({
      model: routed({ context: 200_000, output: 4_096 }),
      entries: entries(user("hello"), assistant("hi")),
      through: "ifNeeded",
    })
    expect(under.declines).toEqual(["under-threshold"])
  })

  test("a guess folds only once the request it sizes could not be sent", async () => {
    const guess = (estimatedTokens: number, confidence: PromptEstimate.Result["confidence"]): PromptEstimate.Result => ({
      heuristicTokens: estimatedTokens,
      estimatedTokens,
      correctionTokens: 0,
      marginTokens: 0,
      deltaTokens: 0,
      growth: 0,
      confidence,
      fallback: confidence === "anchored" ? "none" : "model-changed",
      anchorReportedTokens: 0,
      anchorHeuristicTokens: 0,
    })
    const run = (promptEstimate: PromptEstimate.Result) =>
      drive({
        model: routed({ context: 200_000, output: 4_096 }),
        entries: entries(user(`old ${"detail ".repeat(200)}`), assistant("done"), user("new"), assistant("ok")),
        through: "ifNeeded",
        promptEstimate,
      })
    const sendable = 200_000 - 2_048
    for (const confidence of ["whole", "low"] as const) {
      const pastFoldPoint = await run(guess(sendable, confidence))
      expect(pastFoldPoint.compacted).toBe(false)
      expect(pastFoldPoint.declines).toEqual(["unanchored-estimate"])
      const unsendable = await run(guess(sendable + 1, confidence))
      expect(unsendable.compacted).toBe(true)
      expect(unsendable.declines).toEqual([])
      expect(unsendable.requests.length).toBeGreaterThan(0)
    }
    const measured = await run(guess(sendable, "anchored"))
    expect(measured.compacted).toBe(true)
    expect(measured.declines).toEqual([])
  })

  test("the fold point counts the prompt's fixed part once, however large it is", async () => {
    const model = routed({ context: 200_000, output: 4_096 })
    const estimate = (estimatedTokens: number): PromptEstimate.Result => ({
      heuristicTokens: estimatedTokens,
      estimatedTokens,
      correctionTokens: 0,
      marginTokens: 0,
      deltaTokens: 0,
      growth: 0,
      confidence: "anchored",
      fallback: "none",
      anchorReportedTokens: 0,
      anchorHeuristicTokens: 0,
    })
    const decide = (system: string, estimatedTokens: number) =>
      drive({
        model,
        entries: entries(user(`old ${"detail ".repeat(200)}`), assistant("done"), user("new"), assistant("ok")),
        through: "ifNeeded",
        request: LLM.request({ model, system: [SystemPart.make(system)], messages: [], tools: [] }),
        promptEstimate: estimate(estimatedTokens),
      })
    for (const system of ["You are terse.", "Standing instructions. ".repeat(8_000)]) {
      const nearlyFull = await decide(system, 190_000)
      expect(nearlyFull.declines, `${system.length}-char system prompt`).toEqual(["under-threshold"])
      const full = await decide(system, 198_000)
      expect(full.compacted, `${system.length}-char system prompt`).toBe(true)
    }
  })

  test("a cache-retention target never lowers the model's semantic compaction ceiling", async () => {
    const estimate: PromptEstimate.Result = {
      heuristicTokens: 120_000,
      estimatedTokens: 120_000,
      correctionTokens: 0,
      marginTokens: 0,
      deltaTokens: 0,
      growth: 1,
      confidence: "whole",
      fallback: "none",
      anchorReportedTokens: 0,
      anchorHeuristicTokens: 0,
    }
    const run = await drive({
      model: routed({ context: 262_144, output: 16_384 }),
      entries: entries(user("hello"), assistant("hi")),
      through: "ifNeeded",
      promptEstimate: estimate,
      prefixCacheRetentionTokens: 100_000,
    })
    expect(run.compacted).toBe(false)
    expect(run.declines).toEqual(["under-threshold"])
    expect(run.requests).toHaveLength(0)
  })

  test("a successful compaction declines nothing", async () => {
    const run = await drive({
      model: routed({ context: 200_000, output: 4_096 }),
      entries: entries(user(`old ${"detail ".repeat(200)}`), assistant("done"), user("new"), assistant("ok")),
      answers: [{ text: "## Goal\n- keep going", reason: "stop" }],
    })
    expect(run.compacted).toBe(true)
    expect(run.declines).toEqual([])
    expect(run.published).toEqual([
      "session.next.compaction.started",
      "session.next.compaction.granted",
      "session.next.compaction.delta",
      "session.next.compaction.ended",
    ])
  })
})

describe("a transcript too large for one summarization pass still folds with a summary, in the same session", () => {
  test("it compacts, and no oversized prompt is sent", async () => {
    const context = 12_000
    const model = routed({ context, output: 4_096 })
    const live = LLM.request({
      model,
      messages: [Message.user(`ancient ${"alpha ".repeat(9_000)}`), Message.assistant(`older ${"beta ".repeat(9_000)}`)],
      tools: [],
    })
    const run = await drive({
      model,
      request: live,
      entries: entries(
        user(`ancient ${"alpha ".repeat(9_000)}`),
        assistant(`older ${"beta ".repeat(9_000)}`),
        user("the newest question"),
        assistant("the newest answer"),
      ),
      answers: [{ text: "## Goal\n- carry on", reason: "stop" }],
    })
    expect(run.compacted).toBe(true)
    expect(run.declines).toEqual([])
    expect(run.requests.length).toBeGreaterThan(0)
    expect(run.ended[0]?.data).toMatchObject({ text: "## Goal\n- carry on" })
  })

  test("a carried summary too large for the new window is bounded", async () => {
    const carried = `carried ${"gamma ".repeat(20_000)}`
    const run = await drive({
      model: routed({ context: 8_000, output: 4_096 }),
      entries: entries(compactionMessage(carried, "carried tail"), user("a new question"), assistant("a new answer")),
    })
    expect(run.compacted).toBe(true)
    expect(run.declines).toEqual([])
    expect(run.requests.length).toBeGreaterThan(0)
    expect(run.ended[0]?.data).toMatchObject({ text: expect.stringContaining("## Goal") })
    expect(run.ended[0]?.metadata?.["compaction.after.tokens"]).toBeLessThan(12_000)
  })
})

describe("the Geryon sleep-recovery regression", () => {
  test("a hung compactor yields to a new chat when its slice ends and folds nothing", async () => {
    const scheduler = SessionScheduler.make()
    const model = routed({ context: 12_000, output: 4_096 })
    const declines: SessionCompaction.DeclineReason[] = []
    const failures: SessionCompaction.SummaryFailure[] = []
    let summaryCalls = 0
    const compactor = SessionCompaction.make({
      scheduler,
      events: { publish: () => Effect.void } as unknown as EventV2.Interface,
      llm: {
        stream: () => {
          summaryCalls++
          return Stream.never
        },
      },
      override: { keep: { tokens: 8 } } as never,
      prefixHash: () => Effect.succeed("0".repeat(64)),
    })
    const compactionInput = {
      sessionID,
      entries: entries(
        user(`ancient ${"alpha ".repeat(3_000)}`),
        assistant(`work ${"beta ".repeat(1_000)}`),
        user("the current question"),
        assistant("the current answer"),
      ),
      model,
      request: LLM.request({ model, messages: [], tools: [] }),
      seat: { sessionID: "geryon", deviceKey: "spark", sessionClass: "goal-oriented", concurrency: 1, minRunMs: 50 } as const,
      onDecline: (reason: SessionCompaction.DeclineReason) => declines.push(reason),
      onSummaryFailure: (retry: SessionCompaction.SummaryRetry) =>
        Effect.sync(() => {
          failures.push(retry.failure)
          return "stop" as const
        }),
    }

    const hung = Effect.runFork(compactor.compactAfterOverflow(compactionInput))
    const seatDeadline = Date.now() + 1_000
    while (!(await Effect.runPromise(scheduler.snapshot()))[0]?.inFlightBatch.includes("geryon")) {
      if (Date.now() >= seatDeadline) throw new Error("compaction never took geryon's own seat")
      await Bun.sleep(5)
    }
    expect(summaryCalls).toBe(1)

    const admittedAt = Date.now()
    await Effect.runPromise(
      scheduler.admit({ sessionID: "daedalus", deviceKey: "spark", sessionClass: "interactive-focused", concurrency: 1 }),
    )
    const compacted = await Promise.race([
      Effect.runPromise(Fiber.join(hung)),
      Bun.sleep(1_000).then(() => {
        throw new Error("foreground admission did not preempt the hung compactor")
      }),
    ])
    expect(compacted).toBe(false)
    expect(failures).toEqual(["slice-ended"])
    expect(Date.now() - admittedAt).toBeLessThan(1_000)
    expect(declines).toEqual([])
    expect((await Effect.runPromise(scheduler.snapshot()))[0]).toMatchObject({
      inFlightInteractive: ["daedalus"],
      inFlightBatch: [],
    })
    expect(summaryCalls).toBe(1)

    const packed = packRequest({
      request: LLM.request({
        model,
        messages: [
          Message.user(`old request ${"gamma ".repeat(6_000)}`),
          Message.assistant(`old answer ${"delta ".repeat(6_000)}`),
          Message.user("continue safely"),
        ],
        tools: [],
      }),
      contextSize: 12_000,
    })
    expect(packed.fits).toBe(false)
    expect(packed.messages).toHaveLength(3)

    await Effect.runPromise(scheduler.release({ sessionID: "daedalus", deviceKey: "spark" }))
  }, 3_000)
})

describe("the 4K..1M window table", () => {
  const WINDOWS = [4_096, 8_192, 16_384, 32_768, 65_536, 131_072, 262_144, 524_288, 1_048_576] as const
  const overThreshold = (window: number): PromptEstimate.Result => ({
    heuristicTokens: window,
    estimatedTokens: window,
    correctionTokens: 0,
    marginTokens: 0,
    deltaTokens: 0,
    growth: 0,
    confidence: "anchored",
    fallback: "none",
    anchorReportedTokens: 0,
    anchorHeuristicTokens: 0,
  })
  const conversation = () =>
    entries(
      user(`old ${"detail ".repeat(400)}`),
      assistant(`done ${"more ".repeat(200)}`),
      user("the current question"),
      assistant("the current answer"),
    )

  for (const window of WINDOWS) {
    test(`a ${window}-token window compacts with a model`, async () => {
      const run = await drive({
        model: routed({ context: window, output: 4_096 }),
        entries: conversation(),
        through: "ifNeeded",
        answers: [{ text: "## Goal\n- keep going", reason: "stop" }],
        promptEstimate: overThreshold(window),
      })
      expect(run.compacted).toBe(true)
      expect(run.declines).toEqual([])
      expect(run.ended.at(-1)?.data).toMatchObject({ text: "## Goal\n- keep going" })
      expect(
        (run.ended.at(-1)?.metadata as { readonly "compaction.max.response"?: number })["compaction.max.response"],
      ).toBeGreaterThan(0)
    })

    test(`a ${window}-token window folds nothing when no model can answer`, async () => {
      const run = await drive({
        model: routed({ context: window, output: 4_096 }),
        entries: conversation(),
        through: "ifNeeded",
        answers: [{ text: "", reason: "error", fail: true }],
        promptEstimate: overThreshold(window),
      })
      expect(run.compacted).toBe(false)
      expect(run.declines).toEqual([])
      expect(run.retries.map((retry) => retry.failure)).toEqual(["provider-error"])
      expect(run.ended.at(-1)?.data).toMatchObject({ text: "", failure: "provider-error" })
    })
  }
})
