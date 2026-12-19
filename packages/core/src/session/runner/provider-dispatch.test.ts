import { describe, expect, test } from "bun:test"
import { Effect, Fiber, Layer, Stream } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import fs from "node:fs"
import path from "node:path"
import {
  LLM,
  LLMError,
  LLMEvent,
  Message,
  Model,
  RateLimitReason,
  SystemPart,
  TransportReason,
  Usage,
  type LLMRequest,
} from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-chat"
import * as AnthropicMessages from "@novaclaw/llm/protocols/anthropic-messages"
import { LLMClient, RequestExecutor } from "@novaclaw/llm/route"
import { SessionSchema } from "../schema"
import { SessionScheduler } from "../scheduler"
import type { SessionMessage } from "@novaclaw/schema/session-message"
import { Token } from "../../util/token"
import { ProviderCapability } from "../../provider-capability"
import { ContextPack } from "./context-pack"
import { PromptEstimate } from "./prompt-estimate"
import { ProviderDispatch } from "./provider-dispatch"
import { CloseThinking } from "./close-thinking"
import { ReasoningBudget } from "./reasoning-budget"

const events = {
  publish: () => Effect.void,
} as never

const transient = () =>
  new LLMError({
    module: "test",
    method: "stream",
    reason: new TransportReason({ message: "provider restarting" }),
  })

const immediateTransient = () =>
  new LLMError({
    module: "test",
    method: "stream",
    reason: new RateLimitReason({ message: "provider busy", retryAfterMs: 0 }),
  })

describe("ProviderDispatch", () => {
  test("the compaction buffer preserves a small conversation across every supported context size", () => {
    const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
    const request = LLM.request({
      model,
      generation: { maxTokens: 512 },
      messages: [
        Message.user("Remember the launch code is cobalt."),
        Message.assistant("I will remember cobalt."),
        Message.user("What launch code did I give you?"),
      ],
    })
    for (let contextSize = 4096; contextSize <= 262144; contextSize *= 2) {
      const prepared = ProviderDispatch.prepare({
        request,
        promptCacheKey: "small",
        contextSize,
        minimumResponseReserveTokens: 20_000,
      })
      expect(prepared.request.messages, `${contextSize}-token context`).toEqual(request.messages)
      expect(prepared.packed.fits).toBe(true)
      expect(PromptEstimate.whole(prepared.request) + 512).toBeLessThan(contextSize)
    }
  })

  test("a budgeted turn streams the officer's own reasoning to the caller, live, in one request", async () => {
    const model = Model.make({ id: "officer", provider: "fake", route: OpenAIChat.route })
    const requests: LLMRequest[] = []
    const llm = {
      stream: (request: LLMRequest) => {
        requests.push(request)
        return Stream.fromIterable([
          LLMEvent.reasoningDelta({ id: "r", text: "weigh it" }),
          LLMEvent.textDelta({ id: "t", text: "Done" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
        ])
      },
    } as never
    const output = await Effect.runPromise(
      ProviderDispatch.streamForTest({
        llm,
        request: LLM.request({ model, messages: [Message.user("solve")] }),
        enabled: true,
        budget: 4_096,
      }).pipe(Stream.runCollect, Effect.timeout(2_000)),
    )
    expect(requests).toHaveLength(1)
    expect(requests[0]!.model.id).toBe(model.id)
    expect(requests[0]!.toolChoice).not.toBe("none")
    expect(Array.from(output).filter(LLMEvent.is.reasoningDelta).map((event) => event.text)).toEqual(["weigh it"])
  })

  test("what the provider measured reaches the progress hook before any rewriting of the reply", async () => {
    const model = Model.make({ id: "officer", provider: "fake", route: OpenAIChat.route })
    const measured = { openai: { tokenScores: { token: ["Done"], logprob: [-0.5] } } }
    const llm = {
      stream: () =>
        Stream.fromIterable([
          LLMEvent.textDelta({ id: "t", text: "Done", providerMetadata: measured }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
        ]),
    } as never
    const seen: unknown[] = []
    const output = await Effect.runPromise(
      ProviderDispatch.streamForTest({
        llm,
        request: LLM.request({ model, messages: [Message.user("solve")] }),
        enabled: false,
        budget: 0,
        viscera: {
          arity: new Map(),
          run: () => Effect.succeed(""),
          sensed: () => false,
          feel: Effect.succeed([]),
          continues: false,
          acknowledged: () => false,
          transcribe: () => undefined,
        } as never,
        onProgress: (event) =>
          Effect.sync(() => {
            if (LLMEvent.is.textDelta(event)) seen.push(event.providerMetadata)
          }),
      }).pipe(Stream.runCollect, Effect.timeout(2_000)),
    )
    expect(Array.from(output).filter(LLMEvent.is.textDelta).map((event) => event.text).join("")).toBe("Done")
    expect(seen).toEqual([measured])
  })

  test("🔴 a zero-budget officer on a model server sends no thinking switch at all", async () => {
    const model = Model.make({ id: "flint", provider: "spark", route: OpenAIChat.route })
    const asked = LLM.request({
      model,
      messages: [Message.user("hi")],
      http: { body: { chat_template_kwargs: { custom: true } } },
    })
    expect(ProviderDispatch.withoutHostedReasoning(asked)).toBe(asked)
    const opening = ProviderDispatch.openingRequest({ request: asked, enabled: true, budget: 0 })
    const sent = JSON.parse((await Effect.runPromise(LLMClient.prepare(opening))).bodyText!)
    expect(sent.chat_template_kwargs).toEqual({ custom: true })
    expect(sent.reasoning_effort).toBeUndefined()
    expect(sent.thinking_budget_tokens).toBeUndefined()
    expect(sent.continue_final_message).toBe(true)
    expect(sent.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: `<think>\n${CloseThinking.SPENT}\n</think>\n\n`,
    })
  })

  test("a hosted API, which cannot be continued mid-thought, is told natively not to think", () => {
    const model = Model.make({ id: "claude", provider: "anthropic", route: AnthropicMessages.route })
    const request = ProviderDispatch.withoutHostedReasoning(
      LLM.request({
        model,
        messages: [Message.user("classify this")],
        providerOptions: {
          openai: { promptCacheKey: "stable" },
          gemini: { thinkingConfig: { includeThoughts: true } },
          anthropic: { thinking: { type: "enabled", budgetTokens: 1024 }, beta: "keep" },
        },
      }),
    )
    expect(request.providerOptions?.openai).toMatchObject({ promptCacheKey: "stable", reasoningEffort: "none" })
    expect(request.providerOptions?.anthropic).toEqual({ thinking: { type: "disabled" }, beta: "keep" })
    expect(request.providerOptions?.gemini?.thinkingConfig).toEqual({ thinkingBudget: 0, includeThoughts: false })
  })

  test("🔴 Unlimited outranks the model's default; an unset budget falls back to it", () => {
    expect(ReasoningBudget.resolve("unlimited", 32_000)).toBeUndefined()
    expect(ReasoningBudget.resolve(undefined, 32_000)).toBe(32_000)
    expect(ReasoningBudget.resolve(0, 32_000)).toBe(0)
    expect(ReasoningBudget.resolve(512, undefined)).toBe(512)
  })

  test("an unset budget leaves the officer's thinking alone", () => {
    const model = Model.make({ id: "flint", provider: "spark", route: OpenAIChat.route })
    const asked = LLM.request({ model, messages: [Message.user("hi")] })
    expect(ProviderDispatch.openingRequest({ request: asked, enabled: true, budget: undefined })).toEqual(
      ProviderDispatch.fitOutput(asked),
    )
  })

  test("a learned accepted set replaces the neutral 'none' a no-thinking request would send, on the wire", async () => {
    const model = Model.make({
      id: "muse",
      provider: "gateway",
      route: OpenAIChat.route,
      compatibility: { reasoningEfforts: ["minimal", "low", "medium", "high", "xhigh", "max"] },
    })
    const request = LLM.request({
      model,
      messages: [Message.user("summarise")],
      providerOptions: { openai: { reasoningEffort: "none" } },
    })
    const prepared = await Effect.runPromise(LLMClient.prepare(request))
    expect(JSON.parse(prepared.bodyText!).reasoning_effort).toBe("minimal")
  })

  test("normal and Strict turns consume the shared stages, and neither builds a stream of its own", () => {
    for (const name of ["llm.ts", "strict-drain.ts"]) {
      const source = fs.readFileSync(path.join(import.meta.dir, name), "utf8")
      for (const stage of ["prepare"])
        expect(source, `${name} bypasses ProviderDispatch.${stage}`).toContain(`ProviderDispatch.${stage}(`)
      expect(source, `${name} bypasses the provider ownership bracket`).toMatch(
        /ProviderDispatch\.(?:run|runAndSettle|open|openWith)\(/,
      )
      expect(source, `${name} builds a provider stream outside the door`).not.toContain("ProviderDispatch.stream(")
    }
  })

  test("normal and every long-lived Strict dispatch consult the persisted model switch", () => {
    const ordinary = fs.readFileSync(path.join(import.meta.dir, "llm.ts"), "utf8")
    const strict = fs.readFileSync(path.join(import.meta.dir, "strict-drain.ts"), "utf8")
    const short = fs.readFileSync(path.join(import.meta.dir, "short-answer.ts"), "utf8")
    const compaction = fs.readFileSync(path.join(import.meta.dir, "..", "compaction.ts"), "utf8")

    expect(ordinary).toContain("guardDispatch(catalogModelRef, consumeProviderStream(stream))")
    expect(ordinary).toContain("model: catalogModelRef")
    expect(ordinary).toContain("retryOnReplacedModel(currentStep)")
    expect(strict.match(/consume: \(stream\) =>\s*guardAttempt\(/g)?.length).toBe(2)
    expect(short).toContain("readonly guard: SessionRunnerModel.DispatchGuard")
    expect(short.match(/guardedStream/g)?.length).toBe(3)
    expect(compaction).toContain("Stream.unwrap(input.guard(Effect.sync(() => dependencies.llm.stream(request))))")

    const calls = ordinary.split(/attemptCompaction\(\s*prepared,\s*[^,]+,\s*\{/).slice(1)
    expect(calls).toHaveLength(3)
    for (const call of calls) expect(call.slice(0, 500)).toContain("guard:")
  })

  test("prepares one cache-keyed, context-packed request", () => {
    const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
    const prepared = ProviderDispatch.prepare({
      request: LLM.request({
        model,
        messages: [Message.user("old".repeat(20_000)), Message.user("new task")],
      }),
      promptCacheKey: "stable-session",
      contextSize: 8_192,
    })
    expect(prepared.request.providerOptions?.openai).toMatchObject({ promptCacheKey: "stable-session" })
    expect(prepared.packed.repaired).toBe(0)
    expect(prepared.packed.fits).toBe(false)
    expect(prepared.request.messages.at(-1)).toEqual(Message.user("new task"))
  })

  test("a history over budget reports the overrun and keeps every message", () => {
    const newest = Message.user("x".repeat(40_000))
    const packed = ContextPack.pack([Message.user("an older task"), newest], 1_000)
    expect(packed.fits).toBe(false)
    expect(packed.estimatedTokens).toBeGreaterThan(1_000)
    expect(packed.findings.find((finding) => finding.kind === "budget-overrun")).toMatchObject({
      kind: "budget-overrun",
      limitTokens: 1_000,
      keptMessages: 2,
    })
  })

  test("the packer reserves the compactor's response budget, not only its own 10%", () => {
    const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
    const request = LLM.request({ model, messages: [Message.user("old".repeat(145_000)), Message.user("new task")] })
    const base = ProviderDispatch.prepare({ request, promptCacheKey: "s", contextSize: 128_000 })
    const reserved = ProviderDispatch.prepare({
      request,
      promptCacheKey: "s",
      contextSize: 128_000,
      minimumResponseReserveTokens: 20_000,
    })
    expect(base.packed.fits).toBe(true)
    expect(reserved.packed.fits).toBe(false)
    expect(reserved.packed.messages).toEqual([...request.messages])
  })

  test("does not mistake exact-route prefix retention for semantic capacity", () => {
    const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
    const request = LLM.request({
      model,
      messages: [Message.user("old".repeat(20_000)), Message.user("new task")],
    })
    const ordinary = ProviderDispatch.prepare({ request, promptCacheKey: "stable-session", contextSize: 64_000 })
    const retained = ProviderDispatch.prepare({
      request,
      promptCacheKey: "stable-session",
      contextSize: 64_000,
      prefixCacheRetentionTokens: 1_000,
    })

    expect(ordinary.packed.repaired).toBe(0)
    expect(retained.packed.repaired).toBe(0)
    expect(retained.packed.contextSize).toBe(64_000)
    expect(retained.request.messages).toEqual(ordinary.request.messages)
    expect(retained.request.messages.at(-1)).toEqual(Message.user("new task"))
  })

  test("a budgeted second turn reuses its opening anchor without adding a controller line", async () => {
    const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
    const budget = 64
    const contextSize = 10_000
    const scope: PromptEstimate.Scope = {
      sessionID: "ses_budgeted_anchor" as SessionSchema.ID,
      contextEpoch: 1,
      providerID: "fake",
      modelID: "fake",
      serverKey: "http://fake.test/v1",
      routeID: "openai-chat",
      protocolID: "openai-chat",
      controllerKey: `reasoning-budget:${budget}`,
    }
    const firstBase = LLM.request({
      model,
      system: [SystemPart.make("stable controller test rules")],
      messages: [Message.user("first")],
    })
    const firstOpening = ProviderDispatch.openingRequest({ request: firstBase, enabled: true, budget })
    const firstEstimate = PromptEstimate.resolve({ request: firstOpening, messages: [], scope })
    const firstPrepared = ProviderDispatch.prepare({
      request: firstOpening,
      promptCacheKey: "stable-session",
      contextSize,
      promptCorrectionTokens: firstEstimate.correctionTokens,
      promptMarginTokens: firstEstimate.marginTokens,
    })
    expect(firstPrepared.packed.changed).toBe(false)
    const anchor = PromptEstimate.observe({
      request: firstPrepared.request,
      usage: new Usage({
        inputTokens: PromptEstimate.whole(firstPrepared.request),
        outputTokens: 1,
        nonCachedInputTokens: PromptEstimate.whole(firstPrepared.request),
      }),
      scope,
    })!

    const anchoredTranscript = [
      { type: "assistant", context: { promptAnchor: anchor } },
    ] as unknown as readonly SessionMessage.Message[]
    const plainSystem = firstBase.system
    const openingSystem = firstOpening.system
    const controllerTokens =
      ContextPack.estimateMessages(firstOpening.messages) - ContextPack.estimateMessages(firstBase.messages)
    const packingInput = {
      contextSize,
      tools: firstBase.tools,
      promptMarginTokens: firstEstimate.marginTokens,
    }
    const plainHistoryBudget = ContextPack.budget({ ...packingInput, system: plainSystem })
    const openingHistoryBudget = ContextPack.budget({ ...packingInput, system: openingSystem }) - controllerTokens
    expect(openingSystem).toEqual(plainSystem)
    expect(controllerTokens).toBe(0)
    expect(openingHistoryBudget).toBe(plainHistoryBudget)

    const historyFor = (length: number) => [
      Message.user("first"),
      Message.assistant("x".repeat(length)),
      Message.user("second"),
    ]
    let below = 0
    let above = 1
    while (ContextPack.estimateMessages(historyFor(above)) <= openingHistoryBudget) above *= 2
    while (above - below > 1) {
      const middle = Math.floor((above + below) / 2)
      if (ContextPack.estimateMessages(historyFor(middle)) <= openingHistoryBudget) below = middle
      else above = middle
    }
    const secondMessages = historyFor(above)
    expect(ContextPack.estimateMessages(historyFor(below))).toBeLessThanOrEqual(openingHistoryBudget)
    expect(ContextPack.estimateMessages(secondMessages)).toBeGreaterThan(plainHistoryBudget)

    const secondBase = LLM.request({ model, system: plainSystem, messages: secondMessages })
    const secondOpening = ProviderDispatch.openingRequest({ request: secondBase, enabled: true, budget })
    const secondEstimate = PromptEstimate.resolve({
      request: secondOpening,
      messages: anchoredTranscript,
      scope,
    })
    expect(secondEstimate.fallback).toBe("none")
    expect(secondEstimate.confidence).not.toBe("whole")
    expect(secondEstimate.anchorHeuristicTokens).toBe(anchor.heuristicTokens)

    const plainPacked = ProviderDispatch.prepare({
      request: secondBase,
      promptCacheKey: "stable-session",
      contextSize,
      promptCorrectionTokens: secondEstimate.correctionTokens,
      promptMarginTokens: secondEstimate.marginTokens,
    })
    const openingPacked = ProviderDispatch.prepare({
      request: secondOpening,
      promptCacheKey: "stable-session",
      contextSize,
      promptCorrectionTokens: secondEstimate.correctionTokens,
      promptMarginTokens: secondEstimate.marginTokens,
    })
    expect(plainPacked.packed.repaired).toBe(0)
    expect(openingPacked.packed.repaired).toBe(0)
    expect(plainPacked.packed.fits).toBe(false)
    expect(openingPacked.packed.fits).toBe(false)
    expect(openingPacked.request).toEqual(plainPacked.request)

    const dispatched: LLMRequest[] = []
    const llm = {
      stream: (request: LLMRequest) => {
        dispatched.push(request)
        return Stream.fromIterable([
          LLMEvent.textDelta({ id: "text-0", text: "OK" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
        ])
      },
    } as never
    await Effect.runPromise(
      ProviderDispatch.streamForTest({
        llm,
        request: openingPacked.request,
        preparedOpening: openingPacked.request,
        enabled: true,
        budget,
      }).pipe(Stream.runDrain),
    )
    expect(dispatched).toEqual([openingPacked.request])
    expect(JSON.stringify(dispatched[0]!.messages)).not.toContain(`reasoning budget of about ${budget} tokens`)
  })

  test("routes an enabled completion through the reasoning controller", async () => {
    const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
    const requests: LLMRequest[] = []
    const observed: Array<{
      request: LLMRequest
      usage: unknown
      anchorable: boolean
    }> = []
    const usage = {
      inputTokens: 42,
      outputTokens: 2,
      nonCachedInputTokens: 30,
      cacheReadInputTokens: 12,
    }
    const llm = {
      stream: (request: LLMRequest) => {
        requests.push(request)
        return Stream.fromIterable([
          LLMEvent.textStart({ id: "text-0" }),
          LLMEvent.textDelta({ id: "text-0", text: "OK" }),
          LLMEvent.textEnd({ id: "text-0" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop", usage }),
        ])
      },
    } as never
    const baseRequest = LLM.request({ model, messages: [Message.user("answer")] })
    const opening = ProviderDispatch.openingRequest({ request: baseRequest, enabled: true, budget: 64 })
    await Effect.runPromise(
      ProviderDispatch.streamForTest({
        llm,
        request: baseRequest,
        enabled: true,
        budget: 64,
        onProviderStep: (step) =>
          Effect.sync(() => {
            observed.push(step)
          }),
      }).pipe(Stream.runDrain),
    )
    expect(requests).toHaveLength(1)
    expect(requests[0]).toEqual(opening)
    expect(requests[0]!.messages).toEqual(baseRequest.messages)
    expect(observed).toHaveLength(1)
    expect(observed[0]!.request).toBe(requests[0])
    expect(observed[0]!.usage).toEqual(usage)
    expect(observed[0]!.anchorable).toBe(true)
  })

  test("keeps per-phase observations while the controller emits honest aggregate usage and servedBy", async () => {
    const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
    const requests: LLMRequest[] = []
    const output: LLMEvent[] = []
    const observed: Array<{
      usage: Usage | undefined
      providerMetadata: Readonly<Record<string, unknown>> | undefined
    }> = []
    const firstUsage = new Usage({
      inputTokens: 120,
      outputTokens: 20,
      nonCachedInputTokens: 30,
      cacheReadInputTokens: 80,
      cacheWriteInputTokens: 10,
      reasoningTokens: 5,
      totalTokens: 140,
    })
    const finalUsage = new Usage({
      inputTokens: 180,
      outputTokens: 40,
      nonCachedInputTokens: 40,
      cacheReadInputTokens: 120,
      cacheWriteInputTokens: 20,
      reasoningTokens: 15,
      totalTokens: 220,
    })
    const firstMetadata = { openai: { system_fingerprint: "served-first" } }
    const finalMetadata = { openai: { system_fingerprint: "served-final" } }
    const llm = {
      stream: (request: LLMRequest) => {
        requests.push(request)
        const usage = requests.length === 1 ? firstUsage : finalUsage
        const providerMetadata = requests.length === 1 ? firstMetadata : finalMetadata
        return Stream.fromIterable([
          ...(requests.length === 1
            ? [LLMEvent.reasoningDelta({ id: "reasoning-0", text: "brief thought" })]
            : [LLMEvent.textDelta({ id: "text-0", text: "answer" })]),
          LLMEvent.stepFinish({ index: 0, reason: "stop", usage, providerMetadata }),
          LLMEvent.finish({ reason: "stop", usage, providerMetadata }),
        ])
      },
    } as never

    await Effect.runPromise(
      ProviderDispatch.streamForTest({
        llm,
        request: LLM.request({ model, messages: [Message.user("answer")] }),
        enabled: true,
        budget: 1_000,
        onProviderStep: (step) =>
          Effect.sync(() => {
            observed.push({ usage: step.usage, providerMetadata: step.providerMetadata })
          }),
      }).pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            output.push(event)
          }),
        ),
      ),
    )

    expect(requests).toHaveLength(2)
    expect(observed).toEqual([
      { usage: firstUsage, providerMetadata: firstMetadata },
      { usage: finalUsage, providerMetadata: finalMetadata },
    ])
    const terminals = output.filter((event) => LLMEvent.is.stepFinish(event) || LLMEvent.is.finish(event))
    expect(terminals.map((event) => event.type)).toEqual(["step-finish", "finish"])
    expect(terminals.map((event) => ProviderCapability.servingIdentityOf(event.providerMetadata))).toEqual([
      "served-final",
      "served-final",
    ])
    for (const terminal of terminals) {
      expect(terminal.usage).toMatchObject({
        inputTokens: 300,
        outputTokens: 60,
        nonCachedInputTokens: 70,
        cacheReadInputTokens: 200,
        cacheWriteInputTokens: 30,
        reasoningTokens: 20,
        totalTokens: 360,
      })
    }
  })

  test("observes a settled response even when the provider reports no usage", async () => {
    const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
    const request = LLM.request({ model, messages: [Message.user("answer")] })
    const observed: Array<{
      request: LLMRequest
      usage: unknown
      anchorable: boolean
    }> = []
    const llm = {
      stream: () => Stream.fromIterable([LLMEvent.stepFinish({ index: 0, reason: "stop" })]),
    } as never

    await Effect.runPromise(
      ProviderDispatch.streamForTest({
        llm,
        request,
        enabled: false,
        budget: 0,
        onProviderStep: (step) =>
          Effect.sync(() => {
            observed.push(step)
          }),
      }).pipe(Stream.runDrain),
    )

    expect(observed).toEqual([{ request, usage: undefined, anchorable: true }])
  })

  test("observes the exact settled continuation request below the reasoning controller", async () => {
    const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
    const requests: LLMRequest[] = []
    const observed: Array<{
      request: LLMRequest
      usage: unknown
      anchorable: boolean
    }> = []
    const usage = { inputTokens: 50, outputTokens: 2, nonCachedInputTokens: 50 }
    const llm = {
      stream: (request: LLMRequest) => {
        requests.push(request)
        return requests.length === 1
          ? Stream.fromIterable([LLMEvent.reasoningDelta({ id: "reasoning-0", text: "r".repeat(300) })])
          : Stream.fromIterable([
              LLMEvent.reasoningDelta({ id: "reasoning-0", text: "done" }),
              LLMEvent.textDelta({ id: "text-0", text: "OK" }),
              LLMEvent.stepFinish({ index: 0, reason: "stop", usage }),
            ])
      },
    } as never

    await Effect.runPromise(
      ProviderDispatch.streamForTest({
        llm,
        request: LLM.request({ model, messages: [Message.user("answer")] }),
        enabled: true,
        budget: 100,
        onProviderStep: (step) =>
          Effect.sync(() => {
            observed.push(step)
          }),
      }).pipe(Stream.runDrain),
    )

    expect(requests).toHaveLength(2)
    expect(observed).toEqual([{ request: requests[1], usage, anchorable: false }])
    expect(requests[1]!.http?.body?.continue_final_message).toBe(true)
  })

  test("admits once, retries before output, and always releases", async () => {
    const sessionID = "ses_dispatch" as SessionSchema.ID
    const calls: string[] = []
    let attempts = 0
    const timing: string[] = []
    const scheduler = {
      admit: () => Effect.sync(() => calls.push("admit")),
      release: () => Effect.sync(() => calls.push("release")),
      awaitRevocation: () => Effect.never,
      report: ({ costTokens }: { costTokens: number }) => Effect.sync(() => calls.push(`report:${costTokens}`)),
    } as never
    const result = await Effect.runPromise(
      ProviderDispatch.run({
        events,
        scheduler,
        sessionID,
        slot: {
          sessionID,
          deviceKey: "device",
          sessionClass: "interactive-focused",
        },
        maxAttempts: 2,
        hasOutput: () => false,
        costTokens: () => 12,
        attempt: Effect.suspend(() => {
          attempts++
          return attempts === 1 ? Effect.fail(immediateTransient()) : Effect.void
        }),
        timing: {
          queued: () => timing.push("queued"),
          admitted: () => timing.push("admitted"),
          attemptStarted: (attempt) => timing.push(`start:${attempt}`),
          attemptSettled: (attempt, outcome) => timing.push(`end:${attempt}:${outcome}`),
        },
      }),
    )
    expect(result._tag).toBe("Success")
    expect(attempts).toBe(2)
    expect(calls).toEqual(["admit", "report:12", "release", "release"])
    expect(timing).toEqual(["queued", "admitted", "start:1", "end:1:retry", "start:2", "end:2:completed"])
  })

  test("lowering capacity takes no running request: the excess drains as holders exit", async () => {
    const scheduler = SessionScheduler.make()
    const first = { sessionID: "first", deviceKey: "device", sessionClass: "goal-oriented" as const, concurrency: 2 }
    const second = { sessionID: "second", deviceKey: "device", sessionClass: "goal-oriented" as const, concurrency: 2 }
    let completeFirst!: () => void
    const firstDone = new Promise<void>((resolve) => {
      completeFirst = resolve
    })
    const dispatch = (slot: typeof first) =>
      ProviderDispatch.run({
        events,
        scheduler,
        sessionID: slot.sessionID as SessionSchema.ID,
        slot,
        maxAttempts: 1,
        hasOutput: () => false,
        hasMoreWork: () => false,
        attempt: slot.sessionID === "first" ? Effect.promise(() => firstDone) : Effect.never,
      })
    const firstFiber = Effect.runFork(dispatch(first))
    const secondFiber = Effect.runFork(dispatch(second))
    for (let i = 0; i < 50; i++) {
      if ((await Effect.runPromise(scheduler.snapshot()))[0]?.inFlightBatch.length === 2) break
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    expect((await Effect.runPromise(scheduler.snapshot()))[0]?.inFlightBatch).toEqual(["first", "second"])
    await Effect.runPromise(scheduler.syncDevices({ device: { concurrency: 1 } }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect((await Effect.runPromise(scheduler.snapshot()))[0]?.inFlightBatch).toEqual(["first", "second"])
    const third = { sessionID: "third", deviceKey: "device", sessionClass: "goal-oriented" as const }
    const thirdFiber = Effect.runFork(scheduler.admit(third))
    completeFirst()
    await Effect.runPromise(Fiber.join(firstFiber))
    await new Promise((resolve) => setTimeout(resolve, 20))
    const afterFirst = (await Effect.runPromise(scheduler.snapshot()))[0]
    expect(afterFirst?.inFlightBatch).toEqual(["second"])
    expect(afterFirst?.waiting).toEqual(["third"])
    await Effect.runPromise(Fiber.interrupt(secondFiber))
    await Effect.runPromise(Fiber.join(thirdFiber))
    expect((await Effect.runPromise(scheduler.snapshot()))[0]?.inFlightBatch).toEqual(["third"])
  })

  test("a turn queued for the seat is not granted until the seat frees", async () => {
    const scheduler = SessionScheduler.make()
    const holder = { sessionID: "holder", deviceKey: "device", sessionClass: "goal-oriented" as const, concurrency: 1 }
    const waiter = { sessionID: "waiter", deviceKey: "device", sessionClass: "goal-oriented" as const, concurrency: 1 }
    await Effect.runPromise(scheduler.admit(holder))

    const order: string[] = []
    const fiber = Effect.runFork(
      ProviderDispatch.run({
        events,
        scheduler,
        sessionID: waiter.sessionID as SessionSchema.ID,
        slot: waiter,
        maxAttempts: 1,
        hasOutput: () => false,
        onGranted: () =>
          Effect.sync(() => {
            order.push("granted")
          }),
        attempt: Effect.sync(() => {
          order.push("attempt")
        }),
      }),
    )
    for (let i = 0; i < 50; i++) {
      if ((await Effect.runPromise(scheduler.snapshot()))[0]?.waiting.includes("waiter")) break
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    expect((await Effect.runPromise(scheduler.snapshot()))[0]?.waiting).toContain("waiter")
    expect(order).toEqual([])

    await Effect.runPromise(scheduler.release({ ...holder, idle: true }))
    await Effect.runPromise(Fiber.join(fiber))
    expect(order).toEqual(["granted", "attempt"])
  })

  test("the configured runner budget is the exact HTTP wire-request budget", async () => {
    const sessionID = "ses_exact_wire_budget" as SessionSchema.ID
    let wireRequests = 0
    const scheduler = {
      admit: () => Effect.void,
      release: () => Effect.void,
      awaitRevocation: () => Effect.never,
      report: () => Effect.void,
    } as never
    const httpLayer = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          wireRequests++
          return HttpClientResponse.fromWeb(
            request,
            new Response("server restarting", { status: 503, headers: { "retry-after-ms": "0" } }),
          )
        }),
      ),
    )
    const executorLayer = RequestExecutor.layer.pipe(Layer.provide(httpLayer))

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const executor = yield* RequestExecutor.Service
        return yield* ProviderDispatch.run({
          events,
          scheduler,
          sessionID,
          slot: { sessionID, deviceKey: "device", sessionClass: "interactive-focused" },
          maxAttempts: 3,
          hasOutput: () => false,
          attempt: executor.execute(HttpClientRequest.get("https://provider.test/v1/chat")).pipe(Effect.asVoid),
        })
      }).pipe(Effect.provide(executorLayer)),
    )

    expect(result._tag).toBe("Failure")
    expect(wireRequests).toBe(3)
  })

  test("publishes server-owned live timing at scheduler and provider boundaries", async () => {
    const sessionID = "ses_live_timing" as SessionSchema.ID
    const statuses: Array<{ type: string; timing?: SessionMessage.TurnTiming }> = []
    let reads = 0
    const liveEvents = {
      publish: (_event: unknown, data: { status?: { type: string; timing?: SessionMessage.TurnTiming } }) =>
        Effect.sync(() => {
          if (data.status) statuses.push(data.status)
        }),
    } as never
    const scheduler = {
      admit: () => Effect.void,
      release: () => Effect.void,
      awaitRevocation: () => Effect.never,
      report: () => Effect.void,
    } as never

    await Effect.runPromise(
      ProviderDispatch.run({
        events: liveEvents,
        scheduler,
        sessionID,
        slot: { sessionID, deviceKey: "device", sessionClass: "interactive-focused" },
        maxAttempts: 1,
        hasOutput: () => false,
        attempt: Effect.void,
        timing: {
          live: () => ({ startedAt: ++reads, phases: [], providerAttempts: [] }),
        },
      }),
    )

    expect(statuses).toEqual([
      { type: "busy", timing: { startedAt: 1, phases: [], providerAttempts: [] } },
      { type: "busy", timing: { startedAt: 2, phases: [], providerAttempts: [] } },
      { type: "busy", timing: { startedAt: 3, phases: [], providerAttempts: [] } },
      { type: "busy", timing: { startedAt: 4, phases: [], providerAttempts: [] } },
    ])
  })

  test("never replays after output and still releases the slot", async () => {
    const sessionID = "ses_dispatch" as SessionSchema.ID
    const calls: string[] = []
    let attempts = 0
    const scheduler = {
      admit: () => Effect.sync(() => calls.push("admit")),
      release: () => Effect.sync(() => calls.push("release")),
      awaitRevocation: () => Effect.never,
      report: () => Effect.sync(() => calls.push("report")),
    } as never
    const result = await Effect.runPromise(
      ProviderDispatch.run({
        events,
        scheduler,
        sessionID,
        slot: {
          sessionID,
          deviceKey: "device",
          sessionClass: "interactive-focused",
        },
        maxAttempts: 3,
        hasOutput: () => true,
        attempt: Effect.suspend(() => {
          attempts++
          return Effect.fail(transient())
        }),
      }),
    )
    expect(result._tag).toBe("Failure")
    expect(attempts).toBe(1)
    expect(calls).toEqual(["admit", "release", "release"])
  })

  test("an officer queued for a substitute leaves the line when its own model recovers", async () => {
    const scheduler = SessionScheduler.make()
    await Effect.runPromise(
      scheduler.admit({ sessionID: "holder", deviceKey: "substitute", sessionClass: "goal-oriented", concurrency: 1 }),
    )
    let attempted = false
    const exit = await Effect.runPromiseExit(
      ProviderDispatch.run({
        events,
        scheduler,
        sessionID: "queued" as SessionSchema.ID,
        slot: { sessionID: "queued", deviceKey: "substitute", sessionClass: "goal-oriented", background: true },
        maxAttempts: 1,
        hasOutput: () => false,
        attempt: Effect.sync(() => {
          attempted = true
        }),
        leaveQueue: { when: Effect.sleep("20 millis"), then: () => "assigned model is back" },
      }),
    )
    expect(attempted).toBe(false)
    expect(exit._tag).toBe("Failure")
    expect(String(exit)).toContain("assigned model is back")
    const device = (await Effect.runPromise(scheduler.snapshot()))[0]
    expect(device?.queue).toEqual([])
    expect(device?.inFlightBatch).toEqual(["holder"])
  })

  test("an officer that got its seat first is not pulled out of it", async () => {
    const scheduler = SessionScheduler.make()
    let attempted = false
    const exit = await Effect.runPromiseExit(
      ProviderDispatch.run({
        events,
        scheduler,
        sessionID: "seated" as SessionSchema.ID,
        slot: { sessionID: "seated", deviceKey: "substitute", sessionClass: "goal-oriented", background: true },
        maxAttempts: 1,
        hasOutput: () => false,
        hasMoreWork: () => false,
        attempt: Effect.sync(() => {
          attempted = true
        }),
        leaveQueue: { when: Effect.sleep("20 millis"), then: () => "assigned model is back" },
      }),
    )
    expect(exit._tag).toBe("Success")
    expect(attempted).toBe(true)
  })
})
