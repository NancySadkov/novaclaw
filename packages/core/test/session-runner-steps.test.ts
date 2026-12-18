import { describe, expect, test } from "bun:test"
import { Effect, Fiber } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { AgentV2 } from "@novaclaw/core/agent"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, interruptAfter, makeLatch, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"


const toolCallTurn = (id: string, text: string) => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.toolCall({ id, name: "echo", input: { text } }),
  LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
  LLMEvent.finish({ reason: "tool-calls" }),
]

describe("SessionRunnerLLM — step allowance", () => {
  test("forces a text response on an agent's configured final step", async () => {
    const harness = makeRunnerHarness({
      turns: [toolCallTurn("call-terminal", "done"), completeTurn("final", "Finished at the limit")],
    })

    await drive(
      harness,
      Effect.gen(function* () {
        const agents = yield* AgentV2.Service
        yield* agents.transform((editor) =>
          editor.update(AgentV2.DEFAULT_COLLEAGUE_ID, (agent) => {
            agent.steps = 2
          }),
        )
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Finish at the limit" }),
          resume: false,
        })
        yield* resumeUntil("Finished at the limit")
      }),
      "claim — the final step forces a text response",
    )

    expect(harness.requests).toHaveLength(2)
    expect(harness.requests[0]?.toolChoice).toBeUndefined()
    expect(harness.requests[1]?.toolChoice).toMatchObject({ type: "none" })
    expect(harness.requests[1]?.tools).toEqual(harness.requests[0]?.tools)
    expect(harness.requests[1]?.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: expect.stringContaining("MAXIMUM STEPS REACHED") }],
    })
    expect(harness.executions).toEqual(["done"])
  })

  test("resets the configured step allowance when steering input promotes", async () => {
    const streamStarted = makeLatch()
    const streamGate = makeLatch()
    const harness = makeRunnerHarness({
      turns: [
        toolCallTurn("call-before-steer", "before"),
        toolCallTurn("call-after-steer", "after"),
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.textStart({ id: "text-final" }),
          LLMEvent.textDelta({ id: "text-final", text: "Finished" }),
          LLMEvent.textEnd({ id: "text-final" }),
          LLMEvent.stepFinish({ index: 0, reason: "stop" }),
          LLMEvent.finish({ reason: "stop" }),
        ],
      ],
    })
    harness.controls.streamStarted = streamStarted
    harness.controls.streamGate = streamGate

    await drive(
      harness,
      Effect.gen(function* () {
        const agents = yield* AgentV2.Service
        yield* agents.transform((editor) =>
          editor.update(AgentV2.DEFAULT_COLLEAGUE_ID, (agent) => {
            agent.steps = 2
          }),
        )
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Start work" }),
          resume: false,
        })

        const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => streamStarted.promise)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Change direction" }),
          delivery: "steer",
        })
        yield* interruptAfter("Finished", () => streamGate.open())
        yield* Fiber.await(run)
      }),
      "claim — a steer resets the step allowance",
    )

    expect(harness.requests).toHaveLength(3)
    expect(harness.requests[1]?.toolChoice, "the steer bought a fresh allowance").toBeUndefined()
    expect(harness.requests[1]?.tools).not.toEqual([])
    expect(harness.requests[2]?.toolChoice).toMatchObject({ type: "none" })
    expect(harness.executions).toEqual(["before", "after"])
  })
})
