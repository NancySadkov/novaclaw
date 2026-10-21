import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, SystemPart, Usage, type LLMRequest, type ProviderMetadata } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"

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

  test("marks checkpoint-aborted consumption unreported without fabricating zero usage", () => {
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

    expect(terminal.usage).toMatchObject({
      inputTokens: 80,
      outputTokens: 12,
      nonCachedInputTokens: 20,
      cacheReadInputTokens: 60,
      totalTokens: 92,
    })
    expect(terminal.usage?.cacheWriteInputTokens).toBeUndefined()
    expect(terminal.usage?.reasoningTokens).toBeUndefined()
    expect(terminal.usage?.providerMetadata?.["novaclaw"]?.["reasoningBudget"]).toMatchObject({
      reportedPhases: 1,
      unreportedPhases: 1,
    })
  })

  test("full budget path — reasoning crosses opening then mid checkpoints, forced close", () => {
    const { events, requests } = run(
      [
        [rDelta(300)], // ≈75 tokens > 70 → checkpoint → mid nudge
        [rDelta(120)], // cumulative crosses 100 → checkpoint → end nudge + forced close
        [tDelta("Final: $0.05."), finish("stop")], // end phase answers
      ],
      { budget: 100 },
    )
    expect(types(events)).toEqual([
      "reasoning-start",
      "reasoning-delta", // opening reasoning (kept — not dropped by the checkpoint takeUntil)
      "reasoning-delta", // mid nudge
      "reasoning-delta", // mid reasoning
      "reasoning-delta", // end nudge
      "reasoning-end",
      "text-start",
      "text-delta",
      "text-end",
      "step-finish",
    ])
    expect(requests).toHaveLength(3)
    expect(prefillOf(requests[0]!)).toBe("")
    expect(prefillOf(requests[1]!)).toStartWith("<think>\n")
    expect(prefillOf(requests[1]!)).not.toContain("</think>")
    expect(prefillOf(requests[2]!)).toStartWith("<think>\n")
    expect(prefillOf(requests[2]!)).not.toContain("</think>")
    expect(prefillOf(requests[1]!)).toContain("r".repeat(280))
    expect(prefillOf(requests[1]!)).not.toContain("r".repeat(281))
    expect(requests[0]!.generation?.maxTokens).toBeUndefined()
    expect(requests[1]!.generation?.maxTokens).toBeUndefined()
    expect(requests[0]!.http?.body?.continue_final_message).toBeUndefined()
    expect(requests[1]!.http?.body?.continue_final_message).toBe(true)
    expect(requests[1]!.http?.body?.add_generation_prompt).toBe(false)
  })

  test("RUNAWAY: a model that ignores both nudges is still cut off — no unbounded final phase", () => {
    const runaway = Array.from({ length: 40 }, () => rDelta(4000))
    const { events } = run(
      [
        [rDelta(300)], // opening: >70 → mid nudge
        [rDelta(200)], // mid: crosses 100 → end nudge
        runaway, // end: ignores the nudge and keeps looping
        runaway, // any further phase must ALSO be bounded
        runaway,
      ],
      { budget: 100 },
    )
    const reasoned = events
      .filter((e): e is LLMEvent & { text: string } => e.type === "reasoning-delta")
      .reduce((sum, e) => sum + e.text.length, 0)
    expect(reasoned / 4).toBeLessThan(100 * 4)
    expect(types(events).at(-1)).toBe("step-finish")
    expect(types(events)).toContain("reasoning-end")
  })

  test("HARD STOP: after both nudges are ignored, thinking is DISABLED for the final phase", () => {
    const { requests } = run(
      [
        [rDelta(300)], // opening → mid nudge
        [rDelta(200)], // mid → end nudge
        [rDelta(400)], // end → ignored the nudge → HARD STOP
        [tDelta("391."), finish("stop")], // answers with thinking off
      ],
      { budget: 100 },
    )
    expect(requests).toHaveLength(4)
    const hard = requests[3]!
    expect((hard.http?.body as Record<string, unknown>)?.["chat_template_kwargs"]).toEqual({
      enable_thinking: false,
    })
    expect(prefillOf(hard)).toBe("")
    expect(hard.http?.body?.["continue_final_message"]).toBeUndefined()
    expect(JSON.stringify(hard.messages)).toContain("Do NOT reason further")
    expect(hard.system).toEqual([])
    expect((requests[0]!.http?.body as Record<string, unknown>)?.["chat_template_kwargs"]).toBeUndefined()
  })

  test("closes think but does not answer — forces one answer phase", () => {
    const { events, requests } = run([
      [rDelta(40), finish("stop")], // reasons under budget then stops, no answer
      [tDelta("answer after forced close"), finish("stop")], // forced end phase
    ])
    expect(types(events)).toEqual([
      "reasoning-start",
      "reasoning-delta", // reasoning
      "reasoning-delta", // end nudge
      "reasoning-end",
      "text-start",
      "text-delta",
      "text-end",
      "step-finish",
    ])
    expect(requests).toHaveLength(2)
    expect(prefillOf(requests[1]!)).toStartWith("<think>\n")
    expect(prefillOf(requests[1]!)).not.toContain("</think>")
  })

  test("continuation failure degrades gracefully — no crash, reasoning closed as an error", () => {
    const { events, requests } = run(
      [
        [rDelta(300)], // opening reasoning crosses the checkpoint → mid continuation
        "ERROR", // the continuation request fails
      ],
      { budget: 100 },
    )
    expect(types(events)).toEqual([
      "reasoning-start",
      "reasoning-delta", // opening reasoning
      "reasoning-delta", // mid nudge (emitted before the failed continuation)
      "reasoning-end",
      "step-finish",
    ])
    expect(requests).toHaveLength(2)
    expect(events.at(-1)).toMatchObject({ type: "step-finish", reason: "error" })
  })

  test("partial continuation text can never terminate as a clean answer", () => {
    const { events } = run(
      [[rDelta(300)], { events: [tDelta("partial answer")], error: new Error("connection lost") }],
      { budget: 100 },
    )

    expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", text: "partial answer" }))
    expect(events.at(-1)).toMatchObject({ type: "step-finish", reason: "error" })
  })

  test("tool call ends reasoning and is forwarded", () => {
    const toolCall = LLMEvent.toolCall({ id: "call-1", name: "bash", input: { command: "ls" } })
    const { events } = run([[rDelta(40), toolCall, finish("stop")]])
    expect(types(events)).toEqual([
      "reasoning-start",
      "reasoning-delta", // reasoning
      "reasoning-end",
      "tool-call",
      "step-finish",
    ])
  })
})
