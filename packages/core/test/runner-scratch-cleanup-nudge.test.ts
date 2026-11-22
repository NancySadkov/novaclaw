import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { Database } from "@novaclaw/core/database/database"
import { Nudge } from "@novaclaw/core/nudge"
import { Scratch } from "@novaclaw/core/scratch"
import { ScratchHorizonTable } from "@novaclaw/core/scratch/horizon.sql"
import { ScratchTrash } from "@novaclaw/core/scratch/trash"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionTable } from "@novaclaw/core/session/sql"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"

const WARNING = Nudge.defaults().find((nudge) => nudge.id === Nudge.SCRATCH_CLEANUP_ID)!.text

const warnings = async (listed: readonly string[]) => {
  const folder = await Scratch.ensureForAgent("nova")
  const list = path.join(folder, ScratchTrash.LIST_NAME)
  await fs.writeFile(list, listed.length ? listed.join("\n") + "\n" : "")
  const harness = makeRunnerHarness({
    turns: [completeTurn("first", "First"), completeTurn("second", "Second")],
  })
  let transcript: { type: string; text?: string }[] = []
  try {
    await drive(
      harness,
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        yield* db.update(SessionTable).set({ agent: "nova" }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
        yield* db
          .insert(ScratchHorizonTable)
          .values({ agent: "nova", session_id: HARNESS_SESSION, cycle_at: 100, completed_at: 100, horizon_days: 3, phase: "idle" })
          .onConflictDoUpdate({
            target: ScratchHorizonTable.agent,
            set: { session_id: HARNESS_SESSION, cycle_at: 100, completed_at: 100, horizon_days: 3, phase: "idle" },
          })
          .run()
          .pipe(Effect.orDie)
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "First" }), resume: false })
        yield* resumeUntil("First")
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Second" }), resume: false })
        yield* resumeUntil("Second")
        transcript = (yield* session.context(HARNESS_SESSION)) as typeof transcript
      }),
      "claim — a written trash list warns the officer once",
    )
  } finally {
    await fs.rm(list, { force: true })
  }
  return transcript.filter((message) => message.type === "user" && (message.text ?? "").includes(WARNING.slice(0, 60)))
}

describe("the scratch cleanup warning reaches the officer", () => {
  test("a written list is announced once per cycle, across turns", async () => {
    const delivered = await warnings([path.join(Scratch.forAgent("nova"), "old-notes.txt")])
    expect(delivered.length).toBe(1)
    expect(delivered[0]!.text).toContain("./saved")
  })

  test("CONTROL — an empty list says nothing", async () => {
    expect((await warnings([])).length).toBe(0)
  })
})
