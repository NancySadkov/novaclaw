
import { describe, expect, test } from "bun:test"
import { Effect, Fiber, Stream } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { SessionEvent } from "@novaclaw/core/session/event"
import { FinishAudit } from "@novaclaw/core/session/runner/finish-audit"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness } from "./fixture/runner-harness"
import { subscribeNow } from "./fixture/events"

const exitTurn = (result: string): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.toolCall({ id: "exit-call", name: "exit", input: { result } }),
  LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
  LLMEvent.finish({ reason: "tool-calls" }),
]

const runAudit = async (judgeReplies: string[], exits = 1) => {
  const harness = makeRunnerHarness({
    withExitTool: true,
    turns: [
      ...Array.from({ length: exits }, () => exitTurn("implemented and verified")),
      completeTurn("continued", "Continued after rejection"),
    ],
    utilityTurns: judgeReplies.map((reply) => completeTurn("audit", reply)),
  })
  let transcript: { type: string; text?: string }[] = []
  let result: unknown
  await drive(
    harness,
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      yield* session.prompt({
        sessionID: HARNESS_SESSION,
        prompt: Prompt.make({ text: "Do the work, then exit." }),
        resume: false,
      })
      if (judgeReplies.at(-1) === "YES") yield* session.resume(HARNESS_SESSION)
      else {
        const continued = yield* (yield* subscribeNow(SessionEvent.Text.Ended)).pipe(
          Stream.filter((event) => event.data.sessionID === HARNESS_SESSION && event.data.text.includes("Continued after rejection")),
          Stream.take(1), Stream.runHead, Effect.forkScoped,
        )
        const running = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Fiber.join(continued)
        yield* session.interrupt(HARNESS_SESSION)
        yield* Fiber.await(running)
      }
      transcript = (yield* session.context(HARNESS_SESSION)) as typeof transcript
      result = (yield* session.get(HARNESS_SESSION)).result
    }),
    `exit completion audit retry (${judgeReplies.join(" then ")})`,
  )
  return { harness, transcript, result }
}

describe("an unusable audit reply is retried, exactly once", () => {
  test("an unparseable reply is retried, and a YES on the retry completes the exit", async () => {
    const { harness, result } = await runAudit(["perhaps", "YES"])
    expect(harness.utilityRequests).toHaveLength(2)
    expect(result).toBe("implemented and verified")
  })

  test("the retry is BOUNDED — two unusable replies never become a loop", async () => {
    const { harness, result } = await runAudit(["perhaps", "maybe"])
    expect(harness.utilityRequests).toHaveLength(2)
    expect(result).not.toBe("implemented and verified")
  })

  test("a good reply is not retried at all", async () => {
    const { harness, result } = await runAudit(["YES"])
    expect(harness.utilityRequests).toHaveLength(1)
    expect(result).toBe("implemented and verified")
  })

  test("a considered NO is not retried either — only an unusable reply is", async () => {
    const { harness } = await runAudit(["NO"])
    expect(harness.utilityRequests).toHaveLength(1)
  })

  test("every NO reaches the officer, not only the first one in a context", async () => {
    const { harness, transcript } = await runAudit(["NO", "NO"], 2)
    expect(harness.utilityRequests).toHaveLength(2)
    const verdicts = transcript.filter(
      (message) => message.type === "user" && message.text?.includes(FinishAudit.CONTINUE_NUDGE),
    )
    expect(verdicts).toHaveLength(2)
  })

  test("a review that yields no verdict tells the officer its exit was not accepted", async () => {
    const { harness, transcript, result } = await runAudit(["", ""])
    expect(harness.utilityRequests).toHaveLength(2)
    expect(result).toBeUndefined()
    expect(
      transcript.some((message) => message.type === "user" && message.text?.includes(FinishAudit.UNREVIEWED)),
    ).toBe(true)
  })

  test("reason() names WHY a reply could not be read", () => {
    expect(FinishAudit.reason("")).toBe("empty")
    expect(FinishAudit.reason("perhaps")).toBe("unparsed")
  })
})
