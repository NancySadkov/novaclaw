import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, novaLayers } from "./fixture/runner-harness"

const exitTurn = (result: string): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.toolCall({ id: `exit-${result}`, name: "exit", input: { result } }),
  LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
  LLMEvent.finish({ reason: "tool-calls" }),
]

const QUESTION = "Is the agent still making progress?"
const JUDGED = "JUDGED NUDGE: keep going."

describe("a nudge's model check runs in the session, on the session's own prefix", () => {
  test("the judge request is the last real request plus what came after, with tools kept and blocked", async () => {
    const harness = makeRunnerHarness({
      withExitTool: true,
      turns: [
        completeTurn("first", "First part is done."),
        exitTurn("first part done"),
        completeTurn("second", "Second part is done."),
        exitTurn("second part done"),
      ],
      utilityTurns: [completeTurn("audit-1", "YES"), completeTurn("judge", "yes"), completeTurn("audit-2", "YES")],
    })
    await drive(
      harness,
      Effect.gen(function* () {
        const agents = yield* AgentConfigStore.Service
        yield* agents.setLayers(
          "nova",
          novaLayers({ nudges: [{ id: "judged", name: "Judged", hook: { type: "ask", question: QUESTION }, text: JUDGED }] }),
        )
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Do the first part." }),
          resume: false,
        })
        yield* session.resume(HARNESS_SESSION)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Do the second part." }),
          resume: false,
        })
        yield* session.resume(HARNESS_SESSION)
      }),
      "nudge judge on the session prefix",
    )

    const judge = harness.utilityRequests.find((request) => JSON.stringify(request.messages.at(-2)).includes(QUESTION))
    expect(judge, "the second drive's clock event must reach the judge").toBeDefined()
    const first = harness.requests[1]!
    expect(judge!.system).toEqual(first.system)
    expect(judge!.tools).toEqual(first.tools)
    expect(judge!.toolChoice?.type).toBe("none")
    expect(judge!.messages.slice(0, first.messages.length)).toEqual([...first.messages])
    expect(JSON.stringify(judge!.messages.slice(first.messages.length))).toContain("exit-first part done")
    expect(JSON.stringify(judge!.messages)).not.toContain("---\\n\\nGiven the above")
    expect(JSON.stringify(harness.requests.at(-1)!.messages)).toContain(JUDGED)
  })
})
