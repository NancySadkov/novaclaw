import { describe, expect, test } from "bun:test"
import { DateTime, Effect } from "effect"
import fs from "node:fs/promises"
import path from "node:path"
import { eq } from "drizzle-orm"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionComponentRegistry } from "@novaclaw/core/session/component-registry"
import { Durable } from "@novaclaw/core/session/durable"
import { SessionTable } from "@novaclaw/core/session/sql"
import { SessionEvent } from "@novaclaw/core/session/event"
import { SessionMessage } from "@novaclaw/core/session/message"
import { EventV2 } from "@novaclaw/core/event"
import { Scratch } from "@novaclaw/core/scratch"
import { AbsolutePath } from "@novaclaw/core/schema"
import { tmpdir } from "./fixture/tmpdir"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"

const conversationOf = (request: { readonly messages: ReadonlyArray<unknown> }) => JSON.stringify(request.messages)

describe("SessionRunnerLLM — the one system prompt", () => {
  test("file and work-log changes stay frozen through turns and settings edits, then refresh at compaction", async () => {
    await using project = await tmpdir()
    await fs.writeFile(path.join(project.path, "initial.txt"), "first")
    const agentID = AgentV2.ID.make("prefix_reviewer")
    const scratch = Scratch.forAgent(String(agentID))
    const log = path.join(scratch, "tmp", "history.jsonl")
    await fs.mkdir(path.dirname(log), { recursive: true })
    await fs.writeFile(log, "{}")
    const harness = makeRunnerHarness({
      directory: AbsolutePath.make(project.path),
      turns: [1, 2, 3, 4].map((n) => completeTurn(`turn-${n}`, `Answer ${n}`)),
    })
    try {
      await drive(
        harness,
        Effect.gen(function* () {
          const { db } = yield* Database.Service
          const agents = yield* AgentV2.Service
          const session = yield* SessionV2.Service
          const events = yield* EventV2.Service
          yield* agents.transform((editor) =>
            editor.update(agentID, (agent) => {
              agent.system = "Initial job brief."
              agent.mode = "primary"
            }),
          )
          yield* db
            .update(SessionTable)
            .set({ agent: String(agentID) })
            .where(eq(SessionTable.id, HARNESS_SESSION))
            .run()
            .pipe(Effect.orDie)
          const turn = (text: string, marker: string) =>
            session
              .prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text }), resume: false })
              .pipe(Effect.andThen(resumeUntil(marker)))
          yield* turn("First", "Answer 1")
          yield* Effect.promise(() => fs.writeFile(path.join(project.path, "new-file.txt"), "new"))
          yield* turn("Second", "Answer 2")
          yield* agents.transform((editor) =>
            editor.update(agentID, (agent) => {
              agent.system = "Updated job brief."
            }),
          )
          yield* turn("Third", "Answer 3")
          yield* events.publish(SessionEvent.Compaction.Ended, {
            sessionID: HARNESS_SESSION,
            messageID: SessionMessage.ID.create(),
            timestamp: yield* DateTime.now,
            reason: "auto",
            text: "The first three exchanges are summarized.",
            recent: "",
            ...(yield* harness.currentPrefix),
          })
          yield* turn("Fourth", "Answer 4")
        }),
        "prompt observations belong to the context epoch",
      )
      const systems = harness.requests.map((request) => (request.system ?? []).map((part) => part.text).join("\n"))
      expect(systems).toHaveLength(4)
      expect(systems[0]).toContain("initial.txt")
      expect(systems[0]).toContain(path.basename(log))
      expect(systems[1]).toBe(systems[0])
      expect(systems[2], "the system prompt is the epoch's immutable prefix").toBe(systems[0])
      expect(conversationOf(harness.requests[2]!)).toContain("+ Job Instructions: Updated job brief.")
      expect(systems[3]).toContain("Updated job brief.")
      expect(systems[3]).toContain("new-file.txt")
      expect(systems[3]).toContain(path.basename(log))
    } finally {
      await fs.rm(log, { force: true })
    }
  })

  test("a component change is announced as its delta next turn; the prefix is reused byte-for-byte", async () => {
    const harness = makeRunnerHarness({
      turns: [completeTurn("ordinary", "First"), completeTurn("second", "Second"), completeTurn("third", "Third")],
    })

    await drive(
      harness,
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        const agents = yield* AgentV2.Service
        yield* agents.transform((editor) =>
          editor.update(AgentV2.ID.make("reviewer"), (agent) => {
            agent.name = "Iris"
            agent.title = "Reviewer"
            agent.system = "Review standing job brief."
            agent.mode = "primary"
          }),
        )
        yield* db
          .update(SessionTable)
          .set({ agent: "reviewer" })
          .where(eq(SessionTable.id, HARNESS_SESSION))
          .run()
          .pipe(Effect.orDie)
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "First" }), resume: false })
        yield* resumeUntil("First")

        yield* agents.transform((editor) =>
          editor.update(AgentV2.ID.make("reviewer"), (agent) => {
            agent.system = "A DIFFERENT brief that the next turn must carry."
          }),
        )
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Second" }), resume: false })
        yield* resumeUntil("Second")

        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Third" }), resume: false })
        yield* resumeUntil("Third")
      }),
      "claim — a changed component regenerates the prompt; an unchanged turn reuses it",
    )

    const systems = harness.requests.map((request) => (request.system ?? []).map((part) => part.text))
    expect(systems.length).toBeGreaterThanOrEqual(3)
    for (const system of systems) {
      expect(system).toHaveLength(1)
    }
    const first = systems[0]![0]!
    expect(first).toContain("Your name is Iris")
    expect(first).toContain("Your job title is Reviewer")
    expect(first).toContain("Job Instructions: Review standing job brief.")
    expect(first).toContain("Your superior is Nova")
    expect(first).not.toContain("personality and standing instructions")

    const second = systems[1]![0]!
    expect(second, "a changed job brief rewrote the epoch's prefix").toBe(first)
    expect(conversationOf(harness.requests[1]!), "a changed job brief did not reach the next turn").toContain(
      "+ Job Instructions: A DIFFERENT brief that the next turn must carry.",
    )

    const third = systems[2]![0]!
    expect(third, "an unchanged turn re-rendered the prompt instead of reusing the bytes").toBe(second)
  })

  test("a personality opens the system message, a changed one arrives as a delta, and compaction keeps it first", async () => {
    const harness = makeRunnerHarness({
      turns: [completeTurn("first", "First"), completeTurn("second", "Second"), completeTurn("third", "Third")],
    })

    await drive(
      harness,
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        const agents = yield* AgentV2.Service
        yield* agents.transform((editor) =>
          editor.update(AgentV2.ID.make("muse"), (agent) => {
            agent.name = "Muse"
            agent.personality = "Calm, curious, and quietly ironic."
            agent.system = "Keep the archive in order."
            agent.mode = "primary"
          }),
        )
        yield* db
          .update(SessionTable)
          .set({ agent: "muse" })
          .where(eq(SessionTable.id, HARNESS_SESSION))
          .run()
          .pipe(Effect.orDie)
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "First" }), resume: false })
        yield* resumeUntil("First")
        yield* agents.transform((editor) =>
          editor.update(AgentV2.ID.make("muse"), (agent) => {
            agent.personality = "Warm, patient, and exact."
          }),
        )
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Second" }), resume: false })
        yield* resumeUntil("Second")
        const events = yield* EventV2.Service
        yield* events.publish(SessionEvent.Compaction.Ended, {
          sessionID: HARNESS_SESSION,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          reason: "auto",
          text: "The first two exchanges are summarized.",
          recent: "",
          ...(yield* harness.currentPrefix),
        })
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Third" }), resume: false })
        yield* resumeUntil("Third")
      }),
      "claim — the personality is the first thing the model reads, before and after compaction",
    )

    const systems = harness.requests.map((request) => (request.system ?? []).map((part) => part.text))
    expect(systems[0]).toHaveLength(1)
    expect(systems[0]![0]!.startsWith("Calm, curious, and quietly ironic.\n\nYour tool list is PARTIAL.")).toBeTrue()
    expect(systems[0]![0], "the default personality survived a custom one").not.toContain(
      "You're officer agent of a NovaClaw",
    )
    expect(systems[0]![0]).toContain("Job Instructions: Keep the archive in order.")
    expect(systems[1]![0], "a changed personality rewrote the epoch's prefix").toBe(systems[0]![0])
    expect(conversationOf(harness.requests[1]!)).toContain("+ Warm, patient, and exact.")
    expect(systems[2]).toHaveLength(1)
    expect(
      systems[2]![0]!.startsWith("Warm, patient, and exact.\n\nYour tool list is PARTIAL."),
      "compaction did not rebuild the prefix with the current personality first",
    ).toBeTrue()
    expect(systems[2]![0]).not.toContain("Calm, curious, and quietly ironic.")
    expect(systems[2]![0]).toContain("Job Instructions: Keep the archive in order.")
    expect(conversationOf(harness.requests[2]!)).not.toContain("+ Warm, patient, and exact.")
  })

  test("a renamed officer keeps its chat and prefix; its new name and scratch folder arrive as a delta", async () => {
    const agentID = AgentV2.ID.make("rook")
    const before = await Scratch.ensureForAgent(String(agentID))
    await fs.writeFile(path.join(before, "draft.md"), "kept\n")
    const harness = makeRunnerHarness({
      directory: AbsolutePath.make(before),
      turns: [completeTurn("first", "First"), completeTurn("second", "Second")],
    })
    let after = before
    await drive(
      harness,
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        const agents = yield* AgentV2.Service
        yield* agents.transform((editor) =>
          editor.update(agentID, (agent) => {
            agent.name = "Rook"
            agent.mode = "primary"
          }),
        )
        yield* db.update(SessionTable).set({ agent: String(agentID) }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "First" }), resume: false })
        yield* resumeUntil("First")
        yield* agents.transform((editor) =>
          editor.update(agentID, (agent) => {
            agent.name = "Wren"
          }),
        )
        const settled = Scratch.settle(String(agentID), "Wren")
        expect(settled.kind).toBe("moved")
        after = Scratch.forAgent(String(agentID))
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Second" }), resume: false })
        yield* resumeUntil("Second")
      }),
      "claim — a rename is announced, not re-filed",
    )
    expect(path.basename(after)).toBe("wren")
    expect(await fs.readFile(path.join(after, "draft.md"), "utf8")).toBe("kept\n")
    const systems = harness.requests.map((request) => (request.system ?? []).map((part) => part.text).join("\n"))
    expect(systems).toHaveLength(2)
    expect(systems[0]).toContain("Your name is Rook")
    expect(systems[1], "a rename rewrote the epoch's prefix").toBe(systems[0])
    const delta = conversationOf(harness.requests[1]!)
    const shown = (value: string) => value.replaceAll("\\", "/")
    expect(delta).toContain("+ Your name is Wren")
    expect(delta).toContain(`+ ${shown(after)} is your private intermediate files workspace`)
    expect(delta).toContain(`+ Your project is ${shown(after)}`)
    expect(delta).not.toContain("draft.md")
  })

  test("a memo write waits for the rewrite: the shadow changes no prompt, the materialised area appears after compaction", async () => {
    const harness = makeRunnerHarness({
      turns: [completeTurn("first", "First"), completeTurn("second", "Second"), completeTurn("third", "Third")],
    })

    await drive(
      harness,
      Effect.gen(function* () {
        const components = yield* SessionComponentRegistry.Service
        const events = yield* EventV2.Service
        const { db } = yield* Database.Service
        const agents = yield* AgentV2.Service
        yield* agents.transform((editor) =>
          editor.update(AgentV2.ID.make("reviewer"), (agent) => {
            agent.name = "Iris"
            agent.title = "Reviewer"
            agent.system = "Memo standing job brief."
            agent.mode = "primary"
          }),
        )
        yield* db
          .update(SessionTable)
          .set({ agent: "reviewer" })
          .where(eq(SessionTable.id, HARNESS_SESSION))
          .run()
          .pipe(Effect.orDie)
        const session = yield* SessionV2.Service

        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "First" }), resume: false })
        yield* resumeUntil("First")

        yield* components.put({
          sessionID: HARNESS_SESSION,
          kind: "durable",
          id: "path",
          value: { name: "Path", value: "C:/books" },
        })
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Second" }), resume: false })
        yield* resumeUntil("Second")

        yield* components.put({
          sessionID: HARNESS_SESSION,
          kind: "durable_prompt",
          value: { text: Durable.render([{ id: "path", name: "Path", value: "C:/books" }]) },
          system: true,
        })
        yield* events.publish(SessionEvent.Compaction.Ended, {
          sessionID: HARNESS_SESSION,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          reason: "auto",
          text: "The first two exchanges are summarized.",
          recent: "",
          ...(yield* harness.currentPrefix),
        })
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Third" }), resume: false })
        yield* resumeUntil("Third")
      }),
      "claim — a memo write waits for the rewrite",
    )

    const systems = harness.requests.map((request) => (request.system ?? []).map((part) => part.text).join("\n"))
    const first = systems[0]!
    const second = systems[1]!
    const third = systems[2]!
    expect(first).not.toContain("# memo_set memos")
    expect(second, "a memo write reached the prompt before the rewrite").toBe(first)
    expect(third, "the materialised memo area did not reach the post-rewrite prompt").toContain("# memo_set memos")
    expect(third).toContain("Path: C:/books")
  })
})
