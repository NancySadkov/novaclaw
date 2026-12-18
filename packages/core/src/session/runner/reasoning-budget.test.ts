import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, SystemPart, Usage, type LLMRequest, type ProviderMetadata } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"
import { CloseThinking } from "@novaclaw/core/session/runner/close-thinking"
import { Token } from "@novaclaw/core/util/token"

const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
const base = LLM.request({ model, messages: [Message.user("solve it")] })

const rDelta = (chars: number) => LLMEvent.reasoningDelta({ id: "reasoning-0", text: "r".repeat(chars) })
const tDelta = (text: string) => LLMEvent.textDelta({ id: "text-0", text })
const finish = (reason: "stop" | "length") => LLMEvent.stepFinish({ index: 0, reason })
const terminals = (usage: Usage, providerMetadata: ProviderMetadata) => [
  LLMEvent.stepFinish({ index: 0, reason: "stop", usage, providerMetadata }),
  LLMEvent.finish({ reason: "stop", usage, providerMetadata }),
]

type PhaseScript = LLMEvent[] | "ERROR" | { readonly events: LLMEvent[]; readonly error: Error }

const faker = (phases: PhaseScript[]) => {
  const requests: LLMRequest[] = []
  let call = 0
  const stream = (request: LLMRequest): Stream.Stream<LLMEvent, Error, never> => {
    requests.push(request)
    const script = phases[call] ?? []
    call += 1
    if (script === "ERROR") return Stream.fail(new Error("provider 400"))
    if (Array.isArray(script)) return Stream.fromIterable(script)
    return Stream.concat(Stream.fromIterable(script.events), Stream.fail(script.error))
  }
  return { stream, requests }
}

const run = (phases: PhaseScript[], opts?: { budget?: number }) => {
  const fake = faker(phases)
  const events: LLMEvent[] = []
  Effect.runSync(
    Stream.runForEach(
      ReasoningBudget.stream({
        request: base,
        stream: fake.stream,
        budget: opts?.budget ?? 1000,
      }),
      (event) => Effect.sync(() => void events.push(event)),
    ),
  )
  return { events, requests: fake.requests }
}

const types = (events: LLMEvent[]) => events.map((e) => e.type)
const prefillOf = (request: LLMRequest) => {
  const last = request.messages[request.messages.length - 1]
  if (last?.role !== "assistant") return ""
  const part = last.content?.[0]
  return part && "text" in part ? (part.text as string) : ""
}

describe("ReasoningBudget", () => {
  test("the provider's reasoning-start metadata survives, so replay can name the server's field", () => {
    const tag = { openaiCompatible: { reasoningField: "reasoning" } }
    const { events } = run([
      [
        LLMEvent.reasoningStart({ id: "reasoning-0", providerMetadata: tag }),
        rDelta(10),
        tDelta("done"),
        finish("stop"),
      ],
    ])
    const started = events.filter(LLMEvent.is.reasoningStart)
    expect(started).toHaveLength(1)
    expect(started[0]!.providerMetadata).toEqual(tag)
  })

  test("a healthy opening is byte-for-byte unchanged", () => {
    const request = LLM.request({
      model,
      system: [SystemPart.make("stable system prefix")],
      messages: [Message.user("solve it")],
    })
    const opening = ReasoningBudget.openingRequest({ request, budget: 512 })
    expect(opening).toBe(request)
  })

  test("natural close — reasoning under budget, no injected nudges", () => {
    const { events, requests } = run([[rDelta(40), tDelta("The ball costs $0.05."), finish("stop")]])
    expect(types(events)).toEqual([
      "reasoning-start",
      "reasoning-delta", // model reasoning
      "reasoning-end",
      "text-start",
      "text-delta",
      "text-end",
      "step-finish",
    ])
    expect(requests).toHaveLength(1)
    expect(prefillOf(requests[0]!)).toBe("")
    expect(requests[0]!.messages).toEqual(base.messages)
    expect(requests[0]!.system).toEqual([])
    expect((events[4] as { text: string }).text).toBe("The ball costs $0.05.")
  })

  test("preserves final terminal provenance and aggregates every reported phase usage", () => {
    const firstUsage = new Usage({
      inputTokens: 100,
      outputTokens: 20,
      nonCachedInputTokens: 20,
      cacheReadInputTokens: 70,
      cacheWriteInputTokens: 10,
      reasoningTokens: 5,
      totalTokens: 120,
      providerMetadata: { openai: { prompt_tokens: 100 } },
    })
    const finalUsage = new Usage({
      inputTokens: 150,
      outputTokens: 30,
      nonCachedInputTokens: 30,
      cacheReadInputTokens: 100,
      cacheWriteInputTokens: 20,
      reasoningTokens: 10,
      totalTokens: 180,
      providerMetadata: { openai: { prompt_tokens: 150 } },
    })
    const firstMetadata = { openai: { system_fingerprint: "served-a" } }
    const finalMetadata = { openai: { system_fingerprint: "served-b" } }
    const { events } = run([
      [rDelta(40), ...terminals(firstUsage, firstMetadata)],
      [tDelta("answer"), ...terminals(finalUsage, finalMetadata)],
    ])

    const terminalEvents = events.filter((event) => LLMEvent.is.stepFinish(event) || LLMEvent.is.finish(event))
    expect(terminalEvents.map((event) => event.type)).toEqual(["step-finish", "finish"])
    expect(terminalEvents.map((event) => event.providerMetadata)).toEqual([finalMetadata, finalMetadata])
    for (const terminal of terminalEvents) {
      expect(terminal.usage).toMatchObject({
        inputTokens: 250,
        outputTokens: 50,
        nonCachedInputTokens: 50,
        cacheReadInputTokens: 170,
        cacheWriteInputTokens: 30,
        reasoningTokens: 15,
        totalTokens: 300,
      })
      expect(terminal.usage?.providerMetadata?.["novaclaw"]?.["reasoningBudget"]).toMatchObject({
        reportedPhases: 2,
        unreportedPhases: 0,
      })
    }
  })

  test("🔴 thought streamed in a phase the provider never reported still counts, estimated from what streamed", () => {
    const reported = new Usage({
      inputTokens: 80,
      outputTokens: 12,
      nonCachedInputTokens: 20,
      cacheReadInputTokens: 60,
      totalTokens: 92,
    })
    const { events } = run(
      [[rDelta(300)], [tDelta("answer"), ...terminals(reported, { openai: { system_fingerprint: "served-final" } })]],
      { budget: 100 },
    )
    const terminal = events.find(LLMEvent.is.stepFinish)!

    const streamed = Token.estimateFromChars(300)
    expect(terminal.usage).toMatchObject({
      inputTokens: 80,
      outputTokens: 12 + streamed,
      nonCachedInputTokens: 20,
      cacheReadInputTokens: 60,
      reasoningTokens: streamed,
      totalTokens: 92 + streamed,
    })
    expect(terminal.usage?.cacheWriteInputTokens).toBeUndefined()
    expect(terminal.usage?.providerMetadata?.["novaclaw"]?.["reasoningBudget"]).toMatchObject({
      reportedPhases: 1,
      unreportedPhases: 1,
      estimatedUnreportedOutputTokens: streamed,
    })
  })

  test("🔴 at two thirds of the budget the officer is told how much it spent, then its thought continues", () => {
    const { events, requests } = run(
      [
        [rDelta(300)],
        [rDelta(120)],
        [tDelta("Final: $0.05."), finish("stop")],
      ],
      { budget: 100 },
    )
    const reasoning = events.filter(LLMEvent.is.reasoningDelta).map((event) => event.text)
    expect(reasoning.some((text) => text.includes("I have consumed 67% of my thinking budget, I must act soon."))).toBe(
      true,
    )
    expect(requests).toHaveLength(3)
    expect(prefillOf(requests[0]!)).toBe("")
    expect(prefillOf(requests[1]!)).toStartWith("<think>\n")
    expect(prefillOf(requests[1]!)).not.toContain("</think>")
    expect(prefillOf(requests[1]!)).toContain("I have consumed 67%")
    expect(prefillOf(requests[2]!)).toStartWith("<think>\n")
    expect(prefillOf(requests[2]!)).toEndWith("\n</think>\n\n")
    expect(requests[1]!.http?.body?.continue_final_message).toBe(true)
    expect(requests[1]!.http?.body?.add_generation_prompt).toBe(false)
    expect(events.filter(LLMEvent.is.textDelta).map((event) => event.text).join("")).toBe("Final: $0.05.")
  })

  test("🔴 no request of any phase carries a thinking switch for the server", () => {
    const { requests } = run([[rDelta(300)], [rDelta(200)], [tDelta("ok"), finish("stop")]], { budget: 100 })
    for (const request of requests) {
      const body = (request.http?.body ?? {}) as Record<string, unknown>
      expect(body["chat_template_kwargs"]).toBeUndefined()
      expect(body["thinking_budget_tokens"]).toBeUndefined()
      expect(body["reasoning_effort"]).toBeUndefined()
    }
  })

  test("🔴 a zero budget closes thinking in the first request and never opens it", () => {
    const { events, requests } = run([[LLMEvent.reasoningDelta({ id: "reasoning-0", text: "Hi!" }), finish("stop")]], {
      budget: 0,
    })
    expect(requests).toHaveLength(1)
    expect(prefillOf(requests[0]!)).toBe(`<think>\n${CloseThinking.SPENT}\n</think>\n\n`)
    expect(events.filter(LLMEvent.is.textDelta).map((event) => event.text).join("")).toBe("Hi!")
    expect(events.filter(LLMEvent.is.reasoningDelta)).toHaveLength(0)
  })

  test("🔴 a server that returns a continued thought as plain text still has it read as thought", () => {
    const { events } = run(
      [
        [rDelta(300)],
        [tDelta("still weighing it</thi"), tDelta("nk>\n\nThe answer is 4."), finish("stop")],
      ],
      { budget: 100 },
    )
    expect(events.filter(LLMEvent.is.textDelta).map((event) => event.text).join("")).toBe("The answer is 4.")
    expect(events.filter(LLMEvent.is.reasoningDelta).map((event) => event.text).join("")).toContain("still weighing it")
  })

  test("RUNAWAY: a model that keeps thinking past the budget is closed, not followed", () => {
    const runaway = Array.from({ length: 40 }, () => rDelta(4000))
    const { events, requests } = run([[rDelta(300)], runaway, [tDelta("done"), finish("stop")]], { budget: 100 })
    const reasoned = events
      .filter((e): e is LLMEvent & { text: string } => e.type === "reasoning-delta")
      .reduce((sum, e) => sum + e.text.length, 0)
    expect(reasoned / 4).toBeLessThan(100 * 2)
    expect(requests).toHaveLength(3)
    expect(prefillOf(requests[2]!)).toEndWith("</think>\n\n")
    expect(types(events).at(-1)).toBe("step-finish")
  })

  test("closes think but does not answer — the next request closes it and asks for the answer", () => {
    const { events, requests } = run([
      [rDelta(40), finish("stop")],
      [tDelta("answer after forced close"), finish("stop")],
    ])
    expect(requests).toHaveLength(2)
    expect(prefillOf(requests[1]!)).toEndWith("\n</think>\n\n")
    expect(events.filter(LLMEvent.is.textDelta).map((event) => event.text).join("")).toBe("answer after forced close")
  })

  test("continuation failure degrades gracefully — no crash, reasoning closed as an error", () => {
    const { events, requests } = run([[rDelta(300)], "ERROR"], { budget: 100 })
    expect(types(events)).toEqual(["reasoning-start", "reasoning-delta", "reasoning-delta", "reasoning-end", "step-finish"])
    expect(requests).toHaveLength(2)
    expect(events.at(-1)).toMatchObject({ type: "step-finish", reason: "error" })
  })

  test("partial continuation text can never terminate as a clean answer", () => {
    const { events } = run(
      [[rDelta(300)], { events: [rDelta(1), tDelta("partial answer")], error: new Error("connection lost") }],
      { budget: 100 },
    )
    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", text: "partial answer" }))
    expect(events.at(-1)).toMatchObject({ type: "step-finish", reason: "error" })
  })

  test("tool call ends reasoning and is forwarded", () => {
    const toolCall = LLMEvent.toolCall({ id: "call-1", name: "bash", input: { command: "ls" } })
    const { events } = run([[rDelta(40), toolCall, finish("stop")]])
    expect(types(events)).toEqual(["reasoning-start", "reasoning-delta", "reasoning-end", "tool-call", "step-finish"])
  })
})
