import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { AgentV2 } from "../src/agent"
import { Database } from "../src/database/database"
import { Scratch } from "../src/scratch"
import { SessionV2 } from "../src/session"
import { OldContext } from "../src/session/old-context"
import { SessionTable } from "../src/session/sql"
import { Prompt } from "../src/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"

const systemOf = async (agent: string) => {
  const harness = makeRunnerHarness({ turns: [completeTurn("reply", "Answer one")] })
  await drive(
    harness,
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      yield* agents.transform((editor) =>
        editor.update(AgentV2.ID.make(agent), (draft) => {
          draft.mode = "primary"
        }),
      )
      const { db } = yield* Database.Service
      yield* db.update(SessionTable).set({ agent }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
      const session = yield* SessionV2.Service
      yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Hi" }), resume: false })
      yield* resumeUntil("Answer one")
    }),
    "one turn",
  )
  const system = (harness.requests[0]!.system ?? []).map((part) => part.text).join("\n")
  expect(system).toContain("Your tool list")
  return system
}

test("🔴 a chat with no earlier history does not tell the officer to read a history file that does not exist", async () => {
  const agent = "fresh_history"
  const scratch = Scratch.forAgent(agent)
  await fs.rm(OldContext.file({ scratchFolder: scratch }), { force: true })
  const system = await systemOf(agent)
  expect(system).not.toContain("Earlier work-log")
  expect(system).not.toContain(OldContext.HISTORY_NAME)
})

test("CONTROL — once the history file holds earlier chat, the prompt names it", async () => {
  const agent = "kept_history"
  const scratch = Scratch.forAgent(agent)
  const file = OldContext.file({ scratchFolder: scratch })
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, '{"at":"2026-11-13T00:00:00.000Z","text":"earlier"}\n')
  try {
    expect(await systemOf(agent)).toContain("Earlier work-log")
  } finally {
    await fs.rm(file, { force: true })
  }
})
