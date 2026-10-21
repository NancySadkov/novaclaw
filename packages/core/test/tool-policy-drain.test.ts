import { describe, expect, test } from "bun:test"
import { Effect, Fiber } from "effect"
import { eq } from "drizzle-orm"
import { LLMEvent } from "@novaclaw/llm"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionTable } from "@novaclaw/core/session/sql"
import { Prompt } from "@novaclaw/core/session/prompt"
import type { ToolPolicy } from "@novaclaw/core/tool-policy"
import { HARNESS_SESSION, drive, makeRunnerHarness } from "./fixture/runner-harness"


const toolCallTurn = (id: string, text: string) => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.toolCall({ id, name: "echo", input: { text } }),
  LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
  LLMEvent.finish({ reason: "tool-calls" }),
]

const policy = (id: string, outcome: ToolPolicy.Outcome): ToolPolicy.Provider => ({
  id,
  describe: id,
  evaluate: () => Effect.succeed(outcome),
})

const runWith = async (policies: readonly ToolPolicy.Provider[], label: string, queued = 0) => {
  const harness = makeRunnerHarness({
    turns: [toolCallTurn("call-1", "first"), toolCallTurn("call-2", "second")],
    policies,
  })
  await drive(
    harness,
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      for (let index = 0; index <= queued; index++)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: `Do the work ${index}` }),
          resume: false,
        })
      const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
      yield* Effect.race(
        Effect.gen(function* () {
          while (harness.requests.length < 2) yield* Effect.yieldNow
        }),
        Fiber.await(run).pipe(Effect.asVoid),
      )
      yield* session.interrupt(HARNESS_SESSION)
      yield* Fiber.await(run)
      return yield* session.context(HARNESS_SESSION)
    }),
    label,
  )
  return harness
}

const runSelfDriving = async (policies: readonly ToolPolicy.Provider[], stopAfterContinuation = false) => {
  const harness = makeRunnerHarness({
    turns: [toolCallTurn("call-1", "first"), toolCallTurn("call-2", "second"), toolCallTurn("call-3", "third")],
    policies,
  })
  await drive(
    harness,
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const session = yield* SessionV2.Service
      yield* session.prompt({
        sessionID: HARNESS_SESSION,
        prompt: Prompt.make({ text: "Work until done" }),
        resume: false,
      })
      yield* db
        .update(SessionTable)
        .set({ type: "goal-oriented" })
        .where(eq(SessionTable.id, HARNESS_SESSION))
        .run()
        .pipe(Effect.orDie)
      if (!stopAfterContinuation) yield* session.resume(HARNESS_SESSION)
      else {
        const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        while (harness.requests.length < 2) yield* Effect.yieldNow
        yield* session.interrupt(HARNESS_SESSION)
        yield* Fiber.await(run)
      }
    }),
    "self-driving policy drain",
  )
  return harness
}

describe("a halt stops the drain; a deny does not", () => {
  test("🔴 halt — the refused call is the LAST provider request of the drain", async () => {
    const harness = await runWith(
      [policy("stopper", { type: "halt", reason: "the operator revoked this" })],
      "policy halt",
    )
    expect(harness.requests, "a halt must end the drain, not just the call").toHaveLength(1)
  })

  test("the control — a DENY leaves the drain running, so the count above is about halt", async () => {
    const harness = await runWith([policy("refuser", { type: "deny", reason: "not allowed" })], "policy deny")
    expect(harness.requests.length, "a deny is an observation, not a stop").toBeGreaterThan(1)
  })

  test("the second control — with no policy installed the drain also continues", async () => {
    const harness = await runWith([], "no policy")
    expect(harness.requests.length).toBeGreaterThan(1)
  })

  test("🔴 a QUEUED prompt does not restart a halted drain", async () => {
    const harness = await runWith(
      [policy("stopper", { type: "halt", reason: "the operator revoked this" })],
      "policy halt with queued input",
      1,
    )
    expect(harness.requests, "a queued prompt must not resume a halted drain").toHaveLength(1)
  })

  test("the control for the queued case — a deny lets the queued prompt through", async () => {
    const harness = await runWith([policy("refuser", { type: "deny", reason: "not allowed" })], "policy deny queued", 1)
    expect(harness.requests.length).toBeGreaterThan(1)
  })

  test("🔴 a goal-oriented session does not self-drive past a halt", async () => {
    const harness = await runSelfDriving([policy("stopper", { type: "halt", reason: "the operator revoked this" })])
    expect(harness.requests, "self-drive must not resume a halted drain").toHaveLength(1)
  })

  test("the control — a goal-oriented session DOES self-drive past a deny", async () => {
    const harness = await runSelfDriving([policy("refuser", { type: "deny", reason: "not allowed" })], true)
    expect(harness.requests.length, "without a halt the session keeps working").toBeGreaterThan(1)
  })
})
