import { describe, expect, test } from "bun:test"
import { Effect, Fiber, Schema, Stream } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { AgentV2 } from "@novaclaw/core/agent"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { ApplicationTools } from "@novaclaw/core/tool/application-tools"
import { Tool } from "@novaclaw/core/tool/tool"
import { HARNESS_SESSION, completeTurn, drive, interruptAfter, makeLatch, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"


describe("SessionRunnerLLM — application tools", () => {
  test("advertises and executes a globally attached application tool", async () => {
    const contexts: Tool.Context[] = []
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.toolCall({ id: "call-application", name: "application_context", input: { query: "hello" } }),
          LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
          LLMEvent.finish({ reason: "tool-calls" }),
        ],
        completeTurn("t2", "Done"),
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const applicationTools = yield* ApplicationTools.Service
        yield* applicationTools.register({
          application_context: Tool.make({
            description: "Read application context",
            input: Schema.Struct({ query: Schema.String }),
            output: Schema.Struct({ answer: Schema.String }),
            execute: ({ query }, toolContext) =>
              Effect.sync(() => {
                contexts.push(toolContext)
                return { answer: query.toUpperCase() }
              }),
          }),
        })
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Use application context" }),
          resume: false,
        })
        yield* resumeUntil("Done")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — globally attached application tool",
    )

    expect(harness.requests[0]?.tools.map((tool) => tool.name)).toContain("application_context")
    expect(contexts).toHaveLength(1)
    expect(contexts[0]).toMatchObject({
      sessionID: HARNESS_SESSION,
      agent: AgentV2.DEFAULT_COLLEAGUE_ID,
      assistantMessageID: expect.stringMatching(/^msg_/),
      toolCallID: "call-application",
      model: {
        providerID: "harness",
        id: "harness-model",
      },
    })
    expect(Object.keys(contexts[0] ?? {}).sort(), "the tool context gained or lost a field").toEqual([
      "agent",
      "assistantMessageID",
      "attachmentPaths",
      "deadline",
      "imageBudget",
      "model",
      "sessionID",
      "timing",
      "toolCallID",
    ])
    expect(context).toMatchObject([
      { type: "user", text: "Use application context" },
      {
        type: "assistant",
        content: [
          { type: "tool", id: "call-application", state: { status: "completed", structured: { answer: "HELLO" } } },
        ],
      },
      { type: "assistant", finish: "stop" },
    ])
  })
})

describe("SessionRunnerLLM — local tool execution", () => {
  test("starts recorded local tools eagerly and awaits settlement before continuing", async () => {
    const toolsStarted = makeLatch()
    const toolGate = makeLatch()
    const providerGate = makeLatch()

    const harness = makeRunnerHarness({
      turns: [
        Stream.concat(
          Stream.fromIterable([
            LLMEvent.stepStart({ index: 0 }),
            ...Array.from({ length: 5 }, (_, index) =>
              LLMEvent.toolCall({ id: `call-echo-${index}`, name: "echo", input: { text: `${index}` } }),
            ),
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
    harness.controls.toolsReady = 5
    harness.controls.toolsStarted = toolsStarted
    harness.controls.toolGate = toolGate

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Echo five times" }),
          resume: false,
        })
        const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)

        yield* Effect.promise(() => toolsStarted.promise)
        const observed = yield* session.context(HARNESS_SESSION)

        yield* interruptAfter("Done", () => {
          toolGate.open()
          providerGate.open()
        })
        yield* Fiber.await(run)
        return observed
      }),
      "claim — local tools start eagerly",
    )

    expect(harness.executions, "all five started before the turn finished arriving").toHaveLength(5)
    expect(harness.toolState.maxActive, "they ran CONCURRENTLY, not one after another").toBe(5)
    expect(context).toMatchObject([
      { type: "user", text: "Echo five times" },
      {
        type: "assistant",
        content: Array.from({ length: 5 }, (_, index) => ({
          type: "tool",
          id: `call-echo-${index}`,
          state: { status: "running", input: { text: `${index}` } },
        })),
      },
    ])
  })

  test("continues with reloaded history after durably settling one local tool call", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.toolCall({ id: "call-echo", name: "echo", input: { text: "hello" } }),
          LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
          LLMEvent.finish({ reason: "tool-calls" }),
        ],
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.textStart({ id: "text-final" }),
          LLMEvent.textDelta({ id: "text-final", text: "Done" }),
          LLMEvent.textEnd({ id: "text-final" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
          LLMEvent.finish({ reason: "stop" }),
        ],
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Echo this" }), resume: false })
        yield* resumeUntil("Done")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — continuation reloads settled tool history",
    )

    expect(harness.requests).toHaveLength(2)
    expect(
      harness.requests[1]?.messages.map((message) => message.role),
      "the continuation is built from reloaded history carrying the tool result",
    ).toEqual(["user", "assistant", "tool"])
    expect(harness.authorizations).toMatchObject([{ sessionID: HARNESS_SESSION, toolCallID: "call-echo" }])
    expect(harness.executions).toEqual(["hello"])
    expect(context).toMatchObject([
      { type: "user", text: "Echo this" },
      {
        type: "assistant",
        finish: "tool-calls",
        content: [
          {
            type: "tool",
            id: "call-echo",
            name: "echo",
            state: {
              status: "completed",
              input: { text: "hello" },
              structured: { text: "hello" },
              content: [{ type: "text", text: "hello" }],
            },
          },
        ],
      },
      { type: "assistant", finish: "stop", content: [{ type: "text", id: "text-final", text: "Done" }] },
    ])
  })

  const failingToolTurns = (callID: string, name: string, finalID: string) => [
    [
      LLMEvent.stepStart({ index: 0 }),
      LLMEvent.toolCall({ id: callID, name, input: {} }),
      LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
      LLMEvent.finish({ reason: "tool-calls" }),
    ],
    [
      LLMEvent.stepStart({ index: 0 }),
      LLMEvent.textStart({ id: finalID }),
      LLMEvent.textDelta({ id: finalID, text: "Recovered" }),
      LLMEvent.textEnd({ id: finalID }),
      LLMEvent.stepFinish({ index: 0, reason: "stop" }),
      LLMEvent.finish({ reason: "stop" }),
    ],
  ]

  test("a chat begins by feeling the date and time, and the time a tool finished is felt by the next step", async () => {
    const harness = makeRunnerHarness({ turns: failingToolTurns("call-clock", "missing", "text-after-clock"), toolClock: true })
    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Call missing" }), resume: false })
        yield* resumeUntil("Recovered")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — the clock after a tool is felt",
    )
    expect(context.map((message) => message.type)).toEqual(["user", "synthetic", "assistant", "synthetic", "assistant"])
    expect((context[1] as { readonly text: string }).text).toMatch(/^It is [A-Z][a-z]+day \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.$/)
    expect(JSON.stringify(harness.requests[0]!.messages.at(-1))).toContain('"name":"feel"')
    expect((context[3] as { readonly text: string }).text).toMatch(/^(It is|Now is|The clock says|Time check:) \d\d:\d\d:\d\d\.$/)
    const second = JSON.stringify(harness.requests[1]!.messages.at(-1))
    expect(second).toContain('"name":"feel"')
    expect(second).toMatch(/\d\d:\d\d:\d\d\./)
  })

  test("durably settles local tool failures before continuing", async () => {
    const harness = makeRunnerHarness({ turns: failingToolTurns("call-missing", "missing", "text-after-error") })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Call missing" }),
          resume: false,
        })
        yield* resumeUntil("Recovered")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — an unknown tool settles as an error and the turn continues",
    )

    expect(harness.requests).toHaveLength(2)
    expect(context).toMatchObject([
      { type: "user", text: "Call missing" },
      {
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call-missing",
            state: { status: "error", error: { message: expect.stringContaining("Unknown tool: missing.") } },
          },
        ],
      },
      { type: "assistant", finish: "stop", content: [{ type: "text", id: "text-after-error", text: "Recovered" }] },
    ])
  })

  test("returns unexpected local tool defects to the model and continues", async () => {
    const harness = makeRunnerHarness({ turns: failingToolTurns("call-defect", "defect", "text-after-defect") })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Call defect" }),
          resume: false,
        })
        yield* resumeUntil("Recovered")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a tool defect is returned to the model",
    )

    expect(harness.requests).toHaveLength(2)
    expect(
      harness.requests[1]?.messages.map((message) => message.role),
      "the defect is carried as a tool result in reloaded history",
    ).toEqual(["user", "assistant", "tool"])
    expect(context).toMatchObject([
      { type: "user", text: "Call defect" },
      {
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call-defect",
            state: {
              status: "error",
              error: { type: "unknown", message: "Tool execution failed: unexpected tool defect" },
            },
          },
        ],
      },
      { type: "assistant", finish: "stop", content: [{ type: "text", text: "Recovered" }] },
    ])
  })

  test("settles repeated provider-local tool call IDs against their owning assistant messages", async () => {
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.toolCall({ id: "tool_0", name: "echo", input: { text: "first" } }),
          LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
          LLMEvent.finish({ reason: "tool-calls" }),
        ],
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.toolCall({ id: "tool_0", name: "echo", input: { text: "second" } }),
          LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
          LLMEvent.finish({ reason: "tool-calls" }),
        ],
        completeTurn("t3", "Done"),
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Echo twice" }),
          resume: false,
        })
        yield* resumeUntil("Done")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — repeated call ids settle per assistant message",
    )

    expect(harness.executions).toEqual(["first", "second"])
    expect(harness.requests).toHaveLength(3)
    expect(context).toMatchObject([
      { type: "user", text: "Echo twice" },
      {
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "tool_0",
            state: { status: "completed", structured: { text: "first" }, content: [{ type: "text", text: "first" }] },
          },
        ],
      },
      {
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "tool_0",
            state: { status: "completed", structured: { text: "second" }, content: [{ type: "text", text: "second" }] },
          },
        ],
      },
      { type: "assistant", finish: "stop" },
    ])
  })
})
