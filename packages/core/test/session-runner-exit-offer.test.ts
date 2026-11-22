import { expect, test } from "bun:test"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { AgentV2 } from "../src/agent"
import { Database } from "../src/database/database"
import { SessionV2 } from "../src/session"
import { SessionTable } from "../src/session/sql"
import { Prompt } from "../src/session/prompt"
import { ExitTool } from "../src/tool/exit"
import { ExitAnswer } from "../src/tool/exit-answer"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"

const offeredTools = async (exitReminders: boolean | undefined, operationMode: "interactive" | "unattended" = "interactive") => {
  const harness = makeRunnerHarness({ withExitTool: true, turns: [completeTurn("reply", "Here you go.")] })
  await drive(
    harness,
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      yield* agents.transform((draft) =>
        draft.update(AgentV2.ID.make("quiet"), (agent) => {
          agent.kind = "agent"
          agent.mode = "primary"
          agent.operationMode = operationMode
          if (exitReminders !== undefined) agent.exitReminders = exitReminders
        }),
      )
      const { db } = yield* Database.Service
      yield* db.update(SessionTable).set({ agent: "quiet", short_chat: false }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
      const session = yield* SessionV2.Service
      yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Hello" }), resume: false })
      yield* resumeUntil("Here you go")
    }),
    "one turn for the quiet officer",
  )
  expect(harness.requests.length).toBeGreaterThan(0)
  return new Set((harness.requests[0]!.tools ?? []).map((tool) => tool.name))
}

test("🔴 an interactive officer who opted out of exit reminders is not offered exit, so a reply simply ends the turn", async () => {
  expect((await offeredTools(false)).has(ExitTool.name)).toBe(false)
})

test("CONTROL — by default the interactive officer still has exit", async () => {
  expect((await offeredTools(undefined)).has(ExitTool.name)).toBe(true)
})

test("CONTROL — an unattended officer keeps exit even with reminders off, because only exit ends its work", async () => {
  expect((await offeredTools(false, "unattended")).has(ExitTool.name)).toBe(true)
})

test("🔴 with exit off, a plain reply ends the turn: the runner goes idle after one request and never asks for exit", async () => {
  const harness = makeRunnerHarness({ withExitTool: true, turns: [completeTurn("reply", "Here you go.")] })
  await drive(
    harness,
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      yield* agents.transform((draft) =>
        draft.update(AgentV2.ID.make("quiet"), (agent) => {
          agent.kind = "agent"
          agent.mode = "primary"
          agent.operationMode = "interactive"
          agent.exitReminders = false
        }),
      )
      const { db } = yield* Database.Service
      yield* db.update(SessionTable).set({ agent: "quiet", short_chat: false }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
      const session = yield* SessionV2.Service
      yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Hello" }), resume: false })
      yield* session.resume(HARNESS_SESSION)
    }),
    "the quiet officer settles on its own",
  )
  expect(harness.requests.length).toBe(1)
  const asked = harness.requests.flatMap((request) => request.messages).some((message) =>
    JSON.stringify(message.content).includes(ExitAnswer.RULE.slice(0, 40)),
  )
  expect(asked).toBe(false)
})
