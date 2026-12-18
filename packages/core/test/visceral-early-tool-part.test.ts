import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { EventV2 } from "@novaclaw/core/event"
import { SessionV2 } from "@novaclaw/core/session"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { Visceral } from "@novaclaw/core/visceral"
import { VisceralTools } from "@novaclaw/core/visceral/tools"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"
import { createLLMEventPublisher } from "@novaclaw/core/session/runner/publish-llm-event"

const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
const base = LLM.request({ model, messages: [Message.user("write it")] })
const write = {
  name: "write",
  description: "Write a file.",
  inputSchema: {
    type: "object",
    properties: { filePath: { type: "string" }, content: { type: "string" } },
    required: ["filePath", "content"],
  },
}
const tools = VisceralTools.definitions([write], [])

const viscera: ReasoningBudget.Viscera = {
  arity: Visceral.arityOf(tools),
  run: () => Effect.succeed(""),
  sensed: () => false,
  feel: Effect.succeed([]),
  continues: false,
  acknowledged: () => false,
  awaited: () => true,
  handsOff: () => true,
  handsOffThought: () => true,
  opens: (name) => VisceralTools.opening(tools, name),
  native: (call) => {
    const mapped = VisceralTools.native(tools, call)
    return mapped === undefined || "problem" in mapped ? undefined : mapped
  },
}

const published = () => {
  const seen: Array<{ readonly type: string; readonly data: Record<string, unknown> }> = []
  const events = EventV2.Service.of({
    publish: (definition, data) =>
      Effect.sync(() => {
        seen.push({ type: definition.type, data: data as Record<string, unknown> })
        return { id: EventV2.ID.create(), type: definition.type, data } as EventV2.Payload<typeof definition>
      }),
    subscribe: () => Stream.empty,
    all: () => Stream.empty,
    durable: () => Stream.empty,
    listen: () => Effect.succeed(Effect.void),
    project: () => Effect.void,
    replay: () => Effect.void,
    replayAll: () => Effect.succeed(undefined),
    remove: () => Effect.void,
    claim: () => Effect.void,
  })
  const publisher = createLLMEventPublisher(events, {
    sessionID: SessionV2.ID.make("ses_visceral_early_tool"),
    agent: "build",
    model: { id: ModelV2.ID.make("model"), providerID: ProviderV2.ID.make("provider") },
  })
  return { seen, publisher }
}

const streamed = (
  deltas: readonly string[],
  channel: "speaking" | "thinking" = "speaking",
  used: ReasoningBudget.Viscera = viscera,
) => {
  const { seen, publisher } = published()
  let fed = 0
  const timeline: Array<{ readonly fed: number; readonly type: string; readonly data: Record<string, unknown> }> = []
  const out: LLMEvent[] = []
  Effect.runSync(
    Stream.runForEach(
      ReasoningBudget.stream({
        request: base,
        stream: (_request: LLMRequest) =>
          Stream.fromIterable([
            ...(channel === "thinking" ? [LLMEvent.reasoningStart({ id: "reasoning-0" })] : []),
            ...deltas.map((text) =>
              channel === "thinking"
                ? LLMEvent.reasoningDelta({ id: "reasoning-0", text })
                : LLMEvent.textDelta({ id: "text-0", text }),
            ),
            LLMEvent.stepFinish({ index: 0, reason: "stop" }),
          ]).pipe(Stream.tap(() => Effect.sync(() => void fed++))),
        budget: Number.POSITIVE_INFINITY,
        viscera: used,
      }),
      (event) =>
        Effect.gen(function* () {
          out.push(event)
          const before = seen.length
          yield* publisher.publish(event)
          for (const entry of seen.slice(before)) timeline.push({ fed, ...entry })
        }),
    ),
  )
  const settled = new Set(
    timeline
      .filter((entry) => entry.type === "session.next.tool.failed" || entry.type === "session.next.tool.success")
      .map((entry) => entry.data.callID),
  )
  const called = new Set(
    timeline.filter((entry) => entry.type === "session.next.tool.called").map((entry) => entry.data.callID),
  )
  for (const entry of timeline.filter((entry) => entry.type === "session.next.tool.input.started"))
    expect(settled.has(entry.data.callID) || called.has(entry.data.callID)).toBe(true)
  return { timeline, out }
}

const BODY = Array.from({ length: 40 }, (_, line) => `line ${line} of a long file`)

describe("a visceral tool call shows in the transcript while it is still being written", () => {
  test("the tool part exists, named, before the closing mark arrives, and becomes the finished call", () => {
    const deltas = ["Writing it now. ", "~write notes.txt\n```\n", ...BODY.map((line) => `${line}\n`), "```\n~"]
    const { timeline, out } = streamed(deltas)
    const started = timeline.find((entry) => entry.type === "session.next.tool.input.started")
    expect(started).toBeDefined()
    expect(started!.data.name).toBe("write")
    expect(started!.fed).toBeLessThan(deltas.length)
    expect(started!.fed).toBeLessThanOrEqual(2)
    const called = timeline.find((entry) => entry.type === "session.next.tool.called")
    expect(called).toBeDefined()
    expect(called!.data.callID).toBe(started!.data.callID)
    expect(called!.data.tool).toBe("write")
    expect((called!.data.input as Record<string, unknown>).filePath).toBe("notes.txt")
    expect(timeline.filter((entry) => entry.type === "session.next.tool.input.started")).toHaveLength(1)
    expect(out.filter(LLMEvent.is.toolError)).toHaveLength(0)
  })

  test("a call written while thinking shows the same way", () => {
    const deltas = ["I will write it. ", "~write notes.txt\n```\n", ...BODY.map((line) => `${line}\n`), "```\n~"]
    const { timeline } = streamed(deltas, "thinking")
    const started = timeline.find((entry) => entry.type === "session.next.tool.input.started")
    expect(started?.data.name).toBe("write")
    expect(started!.fed).toBeLessThanOrEqual(3)
    const called = timeline.find((entry) => entry.type === "session.next.tool.called")
    expect(called?.data.callID).toBe(started!.data.callID)
  })

  test("a thought call that runs in place instead of as a tool retires its early part", () => {
    const deltas = ["I will write it. ", "~write notes.txt\n```\n", "one line\n", "```\n~", " Then I stop."]
    const { timeline, out } = streamed(deltas, "thinking", { ...viscera, handsOffThought: () => false })
    const started = timeline.find((entry) => entry.type === "session.next.tool.input.started")
    expect(started?.data.name).toBe("write")
    expect(out.filter(LLMEvent.is.toolCall)).toHaveLength(0)
    const failed = timeline.find((entry) => entry.type === "session.next.tool.failed")
    expect(failed?.data.callID).toBe(started!.data.callID)
  })

  test("a malformed call retires its early part and still reaches the model as written", () => {
    const { timeline, out } = streamed(["Writing it now. ", "~write notes.txt ", "hello world", "~"])
    const started = timeline.find((entry) => entry.type === "session.next.tool.input.started")
    expect(started?.data.name).toBe("write")
    const failed = timeline.find((entry) => entry.type === "session.next.tool.failed")
    expect(failed?.data.callID).toBe(started!.data.callID)
    const calls = out.filter(LLMEvent.is.toolCall)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.name).toBe(Visceral.TOOL)
    expect(calls[0]!.id).not.toBe(started!.data.callID)
  })

  test("a call that never finishes is retired as failed, never left running", () => {
    const { timeline, out } = streamed(["Writing it now. ", "~write notes.txt ", "half a body"])
    const started = timeline.find((entry) => entry.type === "session.next.tool.input.started")
    const ended = timeline.filter(
      (entry) =>
        (entry.type === "session.next.tool.failed" || entry.type === "session.next.tool.called") &&
        entry.data.callID === started?.data.callID,
    )
    expect(started?.data.name).toBe("write")
    expect(ended).toHaveLength(1)
    expect(out.filter(LLMEvent.is.toolCall).every((call) => call.id !== started!.data.callID || ended[0]!.type === "session.next.tool.called")).toBe(true)
  })

  test("prose that only looks like a call opening leaves no tool part behind", () => {
    const { timeline } = streamed(["I used ~write ", "yesterday and it was fine."])
    const startedIDs = timeline
      .filter((entry) => entry.type === "session.next.tool.input.started")
      .map((entry) => entry.data.callID)
    const settledIDs = new Set(
      timeline
        .filter((entry) => entry.type === "session.next.tool.failed" || entry.type === "session.next.tool.called")
        .map((entry) => entry.data.callID),
    )
    for (const id of startedIDs) expect(settledIDs.has(id)).toBe(true)
  })
})
