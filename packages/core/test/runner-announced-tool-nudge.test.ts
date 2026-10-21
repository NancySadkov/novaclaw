import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { LLMEvent } from "@novaclaw/llm"
import { Database } from "@novaclaw/core/database/database"
import { Nudge } from "@novaclaw/core/nudge"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionTable } from "@novaclaw/core/session/sql"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness } from "./fixture/runner-harness"


const announcedFinish = (id: string): LLMEvent[] =>
  completeTurn(id, "Lovely set of files here. Let me open the first one.")

const ANNOUNCED_TOOL_TEXT = Nudge.defaults().find((nudge) => nudge.id === Nudge.ANNOUNCED_TOOL_ID)!.text

const calmFinish = completeTurn("finish-2", "All covered — nothing further is pending.")

const exitTurn = (result: string): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.toolCall({ id: "exit-call", name: "exit", input: { result } }),
  LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
  LLMEvent.finish({ reason: "tool-calls" }),
]

const runShape = async (label: string, pureChat: boolean) => {
  const harness = makeRunnerHarness({
    withExitTool: true,
    turns: [announcedFinish("finish-1"), calmFinish, exitTurn("nothing further is pending")],
    utilityTurns: [completeTurn("audit", "YES")],
  })
  let transcript: { type: string; text?: string }[] = []
  await drive(
    harness,
    Effect.gen(function* () {
      if (pureChat) {
        const { db } = yield* Database.Service
        yield* db
          .update(SessionTable)
          .set({ short_chat: true })
          .where(eq(SessionTable.id, HARNESS_SESSION))
          .run()
          .pipe(Effect.orDie)
      }
      const session = yield* SessionV2.Service
      yield* session.prompt({
        sessionID: HARNESS_SESSION,
        prompt: Prompt.make({ text: "Tell me about this folder." }),
        resume: false,
      })
      yield* session.resume(HARNESS_SESSION)
      transcript = (yield* session.context(HARNESS_SESSION)) as typeof transcript
    }),
    label,
  )
  return transcript.filter(
    (message) => message.type === "user" && (message.text ?? "").includes(ANNOUNCED_TOOL_TEXT.slice(0, 40)),
  )
}

describe("the announced-tool recovery respects the tool horizon", () => {
  test("CONTROL — a tool-bearing session ending on an intent phrase IS steered", async () => {
    const nudges = await runShape("announced-on-agent", false)
    expect(nudges.length).toBe(1)
  })

  test("a Pure Chat (shortChat) session ending on the SAME phrase is NOT steered", async () => {
    const nudges = await runShape("announced-on-pure-chat", true)
    expect(nudges.length).toBe(0)
  })
})
