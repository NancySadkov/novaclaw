import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, conversation, drive, exitTurn, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"


describe("SessionRunnerLLM — turn start", () => {
  test("streams one request with registry definitions from chronological V2 user history", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("t1", "One")] })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "First" }),
          delivery: "steer",
          resume: false,
        })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Second" }),
          delivery: "steer",
          resume: false,
        })
        yield* resumeUntil("One")
        expect(yield* session.messages({ sessionID: HARNESS_SESSION })).toHaveLength(3)
      }),
      "claim — one request from chronological history",
    )

    expect(harness.requests).toHaveLength(1)
    expect(harness.requests[0]?.model).toBe(harness.model)
    expect(harness.requests[0]?.tools.map((tool) => tool.name)).toEqual(["echo", "defect"])
    expect(
      conversation(harness.requests[0]!).map((message) => ({ role: message.role, content: message.content })),
    ).toEqual([
      { role: "user", content: [{ type: "text", text: "First" }] },
      { role: "user", content: [{ type: "text", text: "Second" }] },
    ])
  })

  test("bounds 64-character session prompt cache keys", async () => {
    const longSessionID = SessionV2.ID.make(`ses_${"a".repeat(64)}`)
    const otherLongSessionID = SessionV2.ID.make(`ses_${"b".repeat(64)}`)
    const harness = makeRunnerHarness({
      withExitTool: true,
      turns: [exitTurn("first session done"), exitTurn("second session done")],
      utilityTurns: [completeTurn("audit", "YES"), completeTurn("audit", "YES")],
    })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* harness.seedSession(longSessionID)
        yield* harness.seedSession(otherLongSessionID)
        yield* session.prompt({
          sessionID: longSessionID,
          prompt: Prompt.make({ text: "Run long session" }),
          resume: false,
        })
        yield* session.prompt({
          sessionID: otherLongSessionID,
          prompt: Prompt.make({ text: "Run other long session" }),
          resume: false,
        })
        yield* session.resume(longSessionID)
        yield* session.resume(otherLongSessionID)
      }),
      "claim — bounded prompt cache keys",
    )

    const keys = harness.requests.map((request) => request.providerOptions?.openai?.promptCacheKey)
    expect(keys).toEqual([longSessionID.slice(4), otherLongSessionID.slice(4)])
    expect(keys.every((key) => typeof key === "string" && key.length === 64)).toBe(true)
    expect(keys[0]).not.toBe(keys[1])
  })
})
