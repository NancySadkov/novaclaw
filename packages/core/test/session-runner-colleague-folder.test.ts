import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { AgentWorkspace } from "@novaclaw/core/agent/workspace"
import { Database } from "@novaclaw/core/database/database"
import { Scratch } from "@novaclaw/core/scratch"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionTable } from "@novaclaw/core/session/sql"
import {
  HARNESS_SESSION,
  completeTurn,
  drive,
  isHarnessInjected,
  makeRunnerHarness,
  resumeUntil,
} from "./fixture/runner-harness"


const PREVIOUS_SCRATCH_ROOT = process.env["NOVACLAW_SCRATCH_ROOT"]
const SCRATCH_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-colleague-folder-"))
process.env["NOVACLAW_SCRATCH_ROOT"] = SCRATCH_ROOT
afterAll(() => {
  if (PREVIOUS_SCRATCH_ROOT === undefined) delete process.env["NOVACLAW_SCRATCH_ROOT"]
  else process.env["NOVACLAW_SCRATCH_ROOT"] = PREVIOUS_SCRATCH_ROOT
})

const ASSIGNED = "daedalus"
const UNASSIGNED = "myron"

const ASSIGNED_PROJECT = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-colleague-project-"))
fs.writeFileSync(path.join(ASSIGNED_PROJECT, "ledger.md"), "the books\n")

const UNASSIGNED_SCRATCH = Scratch.forAgent(UNASSIGNED)
fs.mkdirSync(UNASSIGNED_SCRATCH, { recursive: true })
fs.writeFileSync(path.join(UNASSIGNED_SCRATCH, "sketch.txt"), "notes\n")
const shownPath = (value: string) => value.replaceAll("\\", "/")

const folderOf = (agentID: string, directory: string | undefined) =>
  AbsolutePath.make(AgentWorkspace.folderFor({ agentID, directory, kind: "agent" }))

const groundingFor = async (input: {
  readonly agentID: string
  readonly directory: string | undefined
  readonly shortChat?: boolean
  readonly strict?: boolean
  readonly prompt?: string
  readonly chatResume?: boolean
}) => {
  const harness = makeRunnerHarness({
    turns: [completeTurn("t1", "One")],
    directory: folderOf(input.agentID, input.directory),
  })

  await drive(
    harness,
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const agents = yield* AgentV2.Service
      yield* (yield* AgentConfigStore.Service).setLayers(input.agentID, [
        new ConfigAgent.Info({ name: input.agentID, ...(input.directory === undefined ? {} : { directory: input.directory }) }),
      ])
      yield* agents.transform((editor) =>
        editor.update(AgentV2.ID.make(input.agentID), (agent) => {
          agent.name = input.agentID
          agent.system = "Configured officer brief."
          agent.mode = "primary"
          if (input.directory !== undefined) agent.directory = input.directory
        }),
      )
      yield* db
        .update(SessionTable)
        .set({
          agent: input.agentID,
          ...(input.shortChat === undefined ? {} : { short_chat: input.shortChat }),
          ...(input.strict === undefined ? {} : { strict: { enabled: input.strict } }),
        })
        .where(eq(SessionTable.id, HARNESS_SESSION))
        .run()
        .pipe(Effect.orDie)
      const session = yield* SessionV2.Service
      yield* session.prompt({
        sessionID: HARNESS_SESSION,
        prompt: Prompt.make({ text: input.prompt ?? "First" }),
        resume: false,
      })
      yield* input.chatResume === true ? resumeUntil("One") : session.resume(HARNESS_SESSION)
    }),
    `colleague folder — ${input.agentID}`,
  )

  const injected = (harness.requests[0]?.messages ?? []).filter(isHarnessInjected)
  const everything = harness.requests
    .flatMap((request) => [
      ...(request.system ?? []).map((part) => part.text),
      ...request.messages.flatMap((message) =>
        message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])),
      ),
    ])
    .join("\n")
  return {
    requests: harness.requests.length,
    system: (harness.requests[0]?.system ?? []).map((part) => part.text),
    injected: injected.length,
    text: injected
      .flatMap((message) => message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])))
      .join("\n"),
    everything,
  }
}

describe("the folder a colleague was assigned is the folder its turn is grounded in", () => {
  test("🔴 the assigned project is named AND enumerated — and the unassigned colleague gets its own scratch instead", async () => {
    const assigned = await groundingFor({ agentID: ASSIGNED, directory: ASSIGNED_PROJECT, chatResume: true })
    const unassigned = await groundingFor({ agentID: UNASSIGNED, directory: undefined, chatResume: true })

    expect(
      assigned.text,
      "the first turn for a colleague with a stored folder did not name that folder — the model is left to infer a cwd it was never given, which is the failure `project-grounding.ts` exists for",
    ).toContain(`Current working folder: ${shownPath(ASSIGNED_PROJECT)}`)
    expect(unassigned.text, "a colleague with no project was not grounded in its own workspace").toContain(
      `Current working folder: ${shownPath(UNASSIGNED_SCRATCH)}`,
    )

    expect(assigned.text, "the grounding listing did not enumerate the assigned project").toContain("ledger.md")
    expect(unassigned.text, "the grounding listing did not enumerate the colleague's own workspace").toContain(
      "sketch.txt",
    )

    expect(assigned.text, "the assigned colleague was grounded in the OTHER colleague's workspace").not.toContain(
      "sketch.txt",
    )
    expect(unassigned.text, "the unassigned colleague was grounded in the assigned project").not.toContain("ledger.md")
    expect(unassigned.text).not.toContain(shownPath(ASSIGNED_PROJECT))

    expect(
      assigned.everything,
      "an ordinary chat now carries the Fast Chat working-folder line as well as the grounding cadence — the horizon is being paid for twice",
    ).not.toContain("this conversation belongs to")
    expect(
      unassigned.everything,
      "an ordinary chat now carries the Fast Chat working-folder line as well as the grounding cadence",
    ).not.toContain("this conversation belongs to")
  })

  test("🔴 pure Chat receives no assigned project or project guidance", async () => {
    const fast = await groundingFor({ agentID: ASSIGNED, directory: ASSIGNED_PROJECT, shortChat: true })
    expect(fast.requests, "the Fast Chat turn never reached the provider — this case would prove nothing").toBe(1)
    expect(fast.everything, "a pure Chat leaked a project assignment into the model request").not.toContain(
      shownPath(ASSIGNED_PROJECT),
    )
    expect(fast.everything).not.toContain("ledger.md")
    expect(fast.everything).not.toContain("Current working folder")
    expect(fast.everything).not.toContain("upgrade_chat")
    expect(fast.system).toEqual(["Configured officer brief."])
  })

  test("🔴 a Fast Chat with no assigned project is told nothing — a missing line, never a misleading one", async () => {
    const fast = await groundingFor({ agentID: UNASSIGNED, directory: undefined, shortChat: true })
    expect(fast.requests, "the Fast Chat turn never reached the provider — this case would prove nothing").toBe(1)
    expect(
      fast.everything,
      "an unassigned colleague's own scratch folder is now announced as the project this conversation belongs to",
    ).not.toContain("this conversation belongs to")
    expect(fast.everything, "the unassigned Fast Chat names its scratch workspace as a project folder").not.toContain(
      shownPath(UNASSIGNED_SCRATCH),
    )
  })

  test("🔴 Strict carries the assigned folder's CONTENTS instead of the cadence — and never its path", async () => {
    const strict = await groundingFor({ agentID: ASSIGNED, directory: ASSIGNED_PROJECT, strict: true })
    expect(
      strict.requests,
      "the Strict run produced at most one provider request — the step engine did not run, so this case would prove nothing",
    ).toBeGreaterThan(1)
    expect(
      strict.everything,
      "a Strict step prompt did not carry the assigned folder's files — the colleague's project assignment is not reaching the step engine",
    ).toContain("ledger.md")
    expect(strict.everything, "the Strict run was given the OTHER colleague's workspace").not.toContain("sketch.txt")
    expect(
      strict.everything,
      "Strict now carries the chat-level location cadence — if that is intended, this case is the record of the change",
    ).not.toContain("Current working folder")
    expect(
      strict.everything,
      "Strict now states the working folder's absolute path — a welcome change, and this case is where it is recorded",
    ).not.toContain(shownPath(ASSIGNED_PROJECT))
    expect(
      strict.everything,
      "Strict now carries the Fast Chat working-folder line — the fix was supposed to leave the step engine's own horizon alone",
    ).not.toContain("this conversation belongs to")
  })

  test("🔴 a Strict session that answers conversationally still gets the cadence — the fall-through nobody served", async () => {
    const fallthrough = await groundingFor({
      agentID: ASSIGNED,
      directory: ASSIGNED_PROJECT,
      strict: true,
      prompt: "resume",
      chatResume: true,
    })
    expect(
      fallthrough.everything,
      "the Strict session sent this message to the step engine after all — it never reached the chat loop, so this case would prove nothing",
    ).not.toContain("# Working directory")
    expect(
      fallthrough.everything,
      "a conversational turn in a Strict session is told nothing about its working folder — the cadence stood down for Strict and the step prompt never ran, which is the Fast Chat defect from the other direction",
    ).toContain(`Current working folder: ${shownPath(ASSIGNED_PROJECT)}`)
  })
})
