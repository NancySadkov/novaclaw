import { describe, expect, test } from "bun:test"
import { Effect, Fiber, Schema, Stream } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionEvent } from "@novaclaw/core/session/event"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { ApplicationTools } from "@novaclaw/core/tool/application-tools"
import { Tool } from "@novaclaw/core/tool/tool"
import {
  HARNESS_SESSION,
  completeTurn,
  drive,
  makeLatch,
  makeRunnerHarness,
  resumeUntil,
} from "./fixture/runner-harness"
import { tmpdir } from "./fixture/tmpdir"
import { subscribeNow } from "./fixture/events"


const toolCall = (id: string, name: string, input: Record<string, unknown>) => LLMEvent.toolCall({ id, name, input })

describe("the per-turn image budget under PARALLEL tool calls", () => {
  test("two calls dispatched in one turn are charged against the same budget, not one each", async () => {
    const toolsStarted = makeLatch()
    const toolGate = makeLatch()
    const providerGate = makeLatch()

    const harness = makeRunnerHarness({
      turns: [
        Stream.concat(
          Stream.fromIterable([
            LLMEvent.stepStart({ index: 0 }),
            toolCall("call-look-a", "echo", { text: "a" }),
            toolCall("call-look-b", "echo", { text: "b" }),
          ]),
          Stream.fromEffect(Effect.promise(() => providerGate.promise)).pipe(
            Stream.flatMap(() =>
              Stream.fromIterable([
                LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
                LLMEvent.finish({ reason: "tool-calls" }),
              ]),
            ),
          ),
        ),
        completeTurn("t2", "Done"),
      ],
    })
    harness.controls.toolsReady = 2
    harness.controls.toolsStarted = toolsStarted
    harness.controls.toolGate = toolGate

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Look at both" }),
          resume: false,
        })
        const done = yield* (yield* subscribeNow(SessionEvent.Text.Ended)).pipe(
          Stream.filter((event) => event.data.sessionID === HARNESS_SESSION && event.data.text.includes("Done")),
          Stream.take(1),
          Stream.runHead,
          Effect.forkScoped,
        )
        const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => toolsStarted.promise)
        toolGate.open()
        providerGate.open()
        yield* Fiber.join(done)
        yield* session.interrupt(HARNESS_SESSION)
        yield* Fiber.await(run)
      }),
      "claim — one turn, one image budget",
    )

    expect(harness.toolState.maxActive, "the two calls really did overlap — without that there is no race").toBe(2)
    expect(harness.authorizations.map((context) => context.imageBudget)).toEqual([
      { limit: 1, held: 0 },
      { limit: 1, held: 1 },
    ])
  })

  test("a settled call that handed over no pixels returns its reservation to the turn", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          toolCall("call-first", "echo", { text: "one" }),
          LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
          LLMEvent.finish({ reason: "tool-calls" }),
        ],
        [
          LLMEvent.stepStart({ index: 0 }),
          toolCall("call-second", "echo", { text: "two" }),
          LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
          LLMEvent.finish({ reason: "tool-calls" }),
        ],
        completeTurn("t3", "Done"),
      ],
    })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Echo twice" }),
          resume: false,
        })
        yield* resumeUntil("Done")
      }),
      "claim — a text result costs the image budget nothing",
    )

    expect(harness.authorizations.map((context) => context.imageBudget?.held)).toEqual([0, 0])
  })
})

describe("the tool-output summarizer against a model that ignores `enable_thinking:false`", () => {
  test("recovers a real summary from a first attempt that returned nothing in either channel", async () => {
    await using root = await tmpdir()
    const source = Array.from({ length: 2_400 }, (_, index) => `line-${index}\n`).join("")
    const harness = makeRunnerHarness({
      dataRoot: root.path,
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          toolCall("call-large", "large_result", {}),
          LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
          LLMEvent.finish({ reason: "tool-calls" }),
        ],
        completeTurn("final", "Done"),
      ],
      toolSummaryTurns: [
        [LLMEvent.reasoningDelta({ id: "summary-reasoning", text: "r".repeat(1_000) })],
        [
          LLMEvent.textDelta({ id: "summary", text: "Numbered placeholder rows, nothing anomalous." }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
        ],
      ],
    })
    harness.controls.currentModel = harness.makeModel("wide-window", { context: 131_072, output: 4_096 })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        yield* (yield* ApplicationTools.Service).register({
          large_result: Tool.make({
            description: "Return a large report",
            input: Schema.Struct({}),
            output: Schema.Struct({ text: Schema.String }),
            execute: () => Effect.succeed({ text: source }),
            toModelOutput: ({ output }) => [{ type: "text", text: output.text }],
          }),
        })
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Inspect the report" }),
          resume: false,
        })
        yield* resumeUntil("Done")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a thinking summarizer still summarizes",
    )

    const part = context
      .flatMap((message) => (message.type === "assistant" ? message.content : []))
      .find((entry) => entry.type === "tool" && entry.id === "call-large")
    if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("expected a completed tool call")
    const content = part.state.content[0]
    if (content?.type !== "text") throw new Error("expected retained summarized output")
    expect(content.text).toContain("nothing anomalous")

    expect(harness.toolSummaryRequests).toHaveLength(2)
    expect(JSON.stringify(harness.toolSummaryRequests[0]?.messages)).not.toContain(
      "reasoning budget of about 128 tokens",
    )
    expect(
      harness.toolSummaryRequests[1]?.http?.body?.["continue_final_message"],
      "a continuation, not a retry — otherwise the budget is a retry loop wearing a budget's name",
    ).toBe(true)
    expect(harness.toolSummaryRequests[0]?.http?.body?.["chat_template_kwargs"]).toBeUndefined()
    expect(harness.toolSummaryRequests[0]?.generation?.maxTokens).toBeGreaterThanOrEqual(512)
  })
})
