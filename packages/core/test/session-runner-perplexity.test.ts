import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { LLMEvent, TokenScores, Usage, type LLMRequest } from "@novaclaw/llm"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionNotice } from "@novaclaw/core/session/notice"
import { SessionHistory } from "@novaclaw/core/session/history"
import { TokenTrace } from "@novaclaw/core/token-trace/token-trace"
import { ConversationExport } from "@novaclaw/core/train/conversation-export"
import { Genome } from "@novaclaw/core/genome"
import { HARNESS_SESSION, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"

const TOKENS = 12

const scored = (logprob: number, genes?: ReadonlyArray<readonly [string, number]>) =>
  TokenScores.metadata({
    token: Array.from({ length: TOKENS }, (_, index) => ` w${index}`),
    logprob: Array.from({ length: TOKENS }, () => logprob),
    ...(genes === undefined ? {} : { genes: Array.from({ length: TOKENS }, () => genes) }),
  })

const usage = new Usage({ inputTokens: 100, outputTokens: 2 * TOKENS })

const callingTurn = (reasoningMetadata: ReturnType<typeof scored> | undefined, textMetadata: ReturnType<typeof scored> | undefined): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.reasoningStart({ id: "reasoning-0" }),
  LLMEvent.reasoningDelta({ id: "reasoning-0", text: "What is this file?", ...(reasoningMetadata === undefined ? {} : { providerMetadata: reasoningMetadata }) }),
  LLMEvent.reasoningEnd({ id: "reasoning-0" }),
  LLMEvent.textStart({ id: "text-0" }),
  LLMEvent.textDelta({ id: "text-0", text: "Let me look.", ...(textMetadata === undefined ? {} : { providerMetadata: textMetadata }) }),
  LLMEvent.textEnd({ id: "text-0" }),
  LLMEvent.toolCall({ id: "call-missing", name: "missing", input: {} }),
  LLMEvent.stepFinish({ index: 0, reason: "tool-calls", usage }),
  LLMEvent.finish({ reason: "tool-calls", usage }),
]

const closingTurn: LLMEvent[] = [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.textStart({ id: "text-final" }),
  LLMEvent.textDelta({ id: "text-final", text: "Recovered" }),
  LLMEvent.textEnd({ id: "text-final" }),
  LLMEvent.stepFinish({ index: 0, reason: "stop", usage }),
  LLMEvent.finish({ reason: "stop", usage }),
]

const answer = (text: string): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.textStart({ id: "text-answer" }),
  LLMEvent.textDelta({ id: "text-answer", text }),
  LLMEvent.textEnd({ id: "text-answer" }),
  LLMEvent.stepFinish({ index: 0, reason: "stop" }),
  LLMEvent.finish({ reason: "stop" }),
]

const switchedOn = (settings: Record<string, unknown>) =>
  Effect.gen(function* () {
    yield* (yield* AgentV2.Service).transform((editor) =>
      editor.update(AgentV2.DEFAULT_COLLEAGUE_ID, (agent) => {
        Object.assign(agent as unknown as Record<string, unknown>, settings)
      }),
    )
  })

const feltTexts = (request: LLMRequest): string[] =>
  request.messages.flatMap((message) =>
    typeof message.content === "string"
      ? []
      : (message.content as ReadonlyArray<{ type: string; name?: string; result?: { value?: unknown } }>).flatMap((part) =>
          part.type === "tool-result" && part.name === SessionNotice.FELT_TOOL ? [String(part.result?.value ?? "")] : [],
        ),
  )

const bodyOf = (request: LLMRequest) => (request.http?.body ?? {}) as Record<string, unknown>

const twoSteps = (harness: ReturnType<typeof makeRunnerHarness>, settings: Record<string, unknown>, label: string) =>
  drive(
    harness,
    Effect.gen(function* () {
      yield* switchedOn(settings)
      const session = yield* SessionV2.Service
      yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Open the strange file" }), resume: false })
      yield* resumeUntil("Recovered")
      const { db } = yield* Database.Service
      const context = yield* session.context(HARNESS_SESSION)
      const trace = yield* TokenTrace.forMessages(db, context.map((message) => String(message.id)))
      return { context, trace }
    }),
    label,
  )

describe("the perplexity feeling", () => {
  test("off by default: no log-probabilities are asked for and nothing is recorded or felt", async () => {
    const harness = makeRunnerHarness({ turns: [callingTurn(scored(-3), scored(-3)), closingTurn] })
    const { trace } = await twoSteps(harness, {}, "claim — perplexity is opt-in")
    expect(bodyOf(harness.requests[0]!)["logprobs"]).toBeUndefined()
    expect(trace).toEqual([])
    expect(feltTexts(harness.requests[1]!).join(" ")).not.toContain("perplex")
  })

  test("switched on: the scores of one step are recorded per token and felt before the next reasoning block", async () => {
    const harness = makeRunnerHarness({ turns: [callingTurn(scored(-Math.log(20)), scored(-Math.log(20))), closingTurn] })
    const { context, trace } = await twoSteps(harness, { perplexity: true, perplexityThreshold: 3 }, "claim — a perplexing step is felt")
    expect(bodyOf(harness.requests[0]!)).toMatchObject({ logprobs: true, top_logprobs: 0, context_logprobs: true })
    expect(bodyOf(harness.requests[0]!)["gene_statistics"]).toBeUndefined()
    expect(feltTexts(harness.requests[0]!).join(" ")).not.toContain("perplex")
    expect(feltTexts(harness.requests[1]!).join(" ")).toContain("This feels highly perplexing.")
    const first = context.find((message) => message.type === "assistant")!
    expect(trace.map((entry) => [entry.messageID, entry.channel, entry.scores.token.length])).toEqual([
      [String(first.id), "reason", TOKENS],
      [String(first.id), "you", TOKENS],
    ])
    const segment = ConversationExport.conversationOf(context, "Strange file", undefined, trace)
    const reason = segment.findIndex((element) => element.startsWith("reason:"))
    expect(JSON.parse(segment[reason + 1]!.slice("stat:".length))).toEqual({ tokens: TOKENS, surprisal: 35.949, perplexity: 20 })
    const you = segment.findIndex((element) => element.startsWith("you:Let me look."))
    expect(segment[you + 1]).toStartWith("stat:")
    const document = ConversationExport.document({ agentName: "Mira", userName: "Nancy", conversation: segment, exported: 0 })
    const read = Genome.sectionsRead(document as unknown as Record<string, unknown>, "Nancy")
    if (!read.ok) throw new Error(read.error)
    expect(JSON.stringify(read.value.sections[0]!.examples)).not.toContain("surprisal")
  })

  test("tokens the model read are recorded on their own channel, kept out of the export, and do not move the feeling", async () => {
    const read = { openai: { [TokenScores.CONTEXT_KEY]: { token: ["Open", " the", " strange", " file"], logprob: [-9, -9, -9, -9] } } }
    const reading = callingTurn(scored(-0.05), scored(-0.05)).map((event) =>
      LLMEvent.is.stepFinish(event) ? LLMEvent.stepFinish({ index: 0, reason: "tool-calls", usage, providerMetadata: read }) : event,
    )
    const harness = makeRunnerHarness({ turns: [reading, closingTurn] })
    const { context, trace } = await twoSteps(harness, { perplexity: true }, "claim — read tokens are stored apart")
    const first = context.find((message) => message.type === "assistant")!
    expect(trace.map((entry) => [entry.messageID, entry.channel, entry.scores.token.length])).toEqual([
      [String(first.id), "reason", TOKENS],
      [String(first.id), "you", TOKENS],
      [String(first.id), "read", 4],
    ])
    expect(feltTexts(harness.requests[1]!).join(" ")).not.toContain("perplex")
    const segment = ConversationExport.conversationOf(context, "Strange file", undefined, trace)
    expect(segment.filter((element) => element.startsWith("stat:"))).toHaveLength(2)
  })

  test("a confident step is recorded but not felt", async () => {
    const harness = makeRunnerHarness({ turns: [callingTurn(scored(-0.05), scored(-0.05)), closingTurn] })
    const { trace } = await twoSteps(harness, { perplexity: true }, "claim — a confident step is silent")
    expect(trace.length).toBe(2)
    expect(feltTexts(harness.requests[1]!).join(" ")).not.toContain("perplex")
  })

  test("a server that sends no probabilities: nothing is felt, and the user is told once on their next prompt", async () => {
    const harness = makeRunnerHarness({ turns: [callingTurn(undefined, undefined), closingTurn, answer("Second"), answer("Third")] })
    const context = await drive(
      harness,
      Effect.gen(function* () {
        yield* switchedOn({ perplexity: true })
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Open the strange file" }), resume: false })
        yield* resumeUntil("Recovered")
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "And now?" }), resume: false })
        yield* resumeUntil("Second")
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Once more" }), resume: false })
        yield* resumeUntil("Third")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — an unsupported server is announced once",
    )
    const notices = context.filter((message) => message.type === "synthetic" && message.text.includes("Perplexity is switched on"))
    expect(notices.length).toBe(1)
    const secondPrompt = context.findIndex((message) => message.type === "user" && message.text === "And now?")
    expect(context.indexOf(notices[0]!)).toBeGreaterThan(secondPrompt)
    expect(harness.requests.flatMap(feltTexts).join(" ")).not.toContain("perplex")
  })

  test("self assess asks the colleague itself and needs nothing from the server", async () => {
    const harness = makeRunnerHarness({
      turns: [callingTurn(undefined, undefined), closingTurn],
      utilityTurns: [answer("moderately")],
    })
    await twoSteps(harness, { perplexitySelfAssess: true }, "claim — self-assessed perplexity is felt")
    expect(bodyOf(harness.requests[0]!)["logprobs"]).toBeUndefined()
    expect(JSON.stringify(harness.utilityRequests.at(-1)?.messages)).toContain("How perplexed are you")
    expect(feltTexts(harness.requests[1]!).join(" ")).toContain("I feel moderately perplexed.")
  })
})

describe("genome statistics", () => {
  test("switched on: gene pairs are asked for, recorded per token and exported per item", async () => {
    const genes = [
      ["identity", 204],
      ["shell", 51],
    ] as const
    const harness = makeRunnerHarness({ turns: [callingTurn(scored(-0.1, genes), scored(-0.1, [["shell", 255]])), closingTurn] })
    const { context, trace } = await twoSteps(harness, { geneStatistics: true }, "claim — gene shares are recorded")
    expect(bodyOf(harness.requests[0]!)).toMatchObject({ logprobs: true, gene_statistics: true })
    expect(bodyOf(harness.requests[0]!)["context_logprobs"]).toBeUndefined()
    expect(trace[0]!.scores.genes?.[0]).toEqual([
      ["identity", 204],
      ["shell", 51],
    ])
    expect(feltTexts(harness.requests[1]!).join(" ")).not.toContain("perplex")
    const segment = ConversationExport.conversationOf(context, "Strange file", undefined, trace)
    const reason = segment.findIndex((element) => element.startsWith("reason:"))
    expect(JSON.parse(segment[reason + 1]!.slice("stat:".length)).genes).toEqual([
      ["identity", 9.6],
      ["shell", 2.4],
    ])
    const you = segment.findIndex((element) => element.startsWith("you:Let me look."))
    expect(JSON.parse(segment[you + 1]!.slice("stat:".length)).genes).toEqual([["shell", 12]])
  })

  test("a server that scores tokens but names no genes is announced on the next prompt", async () => {
    const harness = makeRunnerHarness({ turns: [callingTurn(scored(-0.1), scored(-0.1)), closingTurn, answer("Second")] })
    const context = await drive(
      harness,
      Effect.gen(function* () {
        yield* switchedOn({ geneStatistics: true })
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Open the strange file" }), resume: false })
        yield* resumeUntil("Recovered")
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "And now?" }), resume: false })
        yield* resumeUntil("Second")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — missing gene shares are announced",
    )
    const texts = context.flatMap((message) => (message.type === "synthetic" ? [message.text] : []))
    expect(texts.filter((text) => text.includes("Genome statistics are switched on")).length).toBe(1)
    expect(texts.some((text) => text.includes("Perplexity is switched on"))).toBe(false)
  })

  test("clearing the chat forgets its token scores", async () => {
    const harness = makeRunnerHarness({ turns: [callingTurn(scored(-0.1), scored(-0.1)), closingTurn] })
    const remaining = await drive(
      harness,
      Effect.gen(function* () {
        yield* switchedOn({ perplexity: true })
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Open the strange file" }), resume: false })
        yield* resumeUntil("Recovered")
        const { db } = yield* Database.Service
        const before = yield* TokenTrace.since(db, HARNESS_SESSION, 0)
        yield* SessionHistory.clearMessages(db, HARNESS_SESSION)
        return { before: before.length, after: (yield* TokenTrace.since(db, HARNESS_SESSION, 0)).length }
      }),
      "claim — token scores are per session",
    )
    expect(remaining).toEqual({ before: 2, after: 0 })
  })
})
