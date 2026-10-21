import { describe, expect, test } from "bun:test"
import { Cause, Effect, Exit, Schema } from "effect"
import { eq } from "drizzle-orm"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionContextEpochTable } from "@novaclaw/core/session/sql"
import { ContextSnapshotDecodeError } from "@novaclaw/core/session/error"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, makeLatch, resumeUntil } from "./fixture/runner-harness"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { Tool } from "@novaclaw/core/tool/tool"
import { PromptEstimate } from "@novaclaw/core/session/runner/prompt-estimate"
import { EventV2 } from "@novaclaw/core/event"
import { SessionEvent } from "@novaclaw/core/session/event"

describe("SessionRunnerLLM — the one prompt baseline", () => {
  test.each(["automatic", "manual"])(
    "%s: a native prefix shrinks from 1M to 4K and stays stable when switching back",
    async (mode) => {
      const harness = makeRunnerHarness({
        turns: [
          completeTurn("large", "First."),
          ...(mode === "manual" ? [completeTurn("summary", "## Goal\n- Continue this task")] : []),
          completeTurn("small", "Second."),
          completeTurn("large-again", "Third."),
        ],
      })
      harness.controls.currentModel = harness.makeModel("large", { context: 1048576, output: 512 })
      await drive(
        harness,
        Effect.gen(function* () {
          const tools = yield* ToolRegistry.Service
          const fake = (description: string) =>
            Tool.make({
              description,
              input: Schema.Struct({}),
              output: Schema.String,
              execute: () => Effect.succeed("ok"),
            })
          yield* tools.register({
            tool_search: fake("Discover tools"),
            tool_call: fake("Call a discovered tool"),
            bulky: fake("long native documentation ".repeat(3000)),
          })
          const session = yield* SessionV2.Service
          for (const [model, context, marker] of [
            ["large", 1048576, "First."],
            ["small", 4096, "Second."],
            ["large-again", 1048576, "Third."],
          ] as const) {
            harness.controls.currentModel = harness.makeModel(model, { context, output: 512 })
            if (mode === "manual" && context === 4096) {
              const ended = makeLatch()
              const events = yield* EventV2.Service
              const unsubscribe = yield* events.listen((event) => {
                if (event.type === SessionEvent.Compaction.Ended.type) ended.open()
                return Effect.void
              })
              yield* session.compact({ sessionID: HARNESS_SESSION })
              yield* Effect.promise(() => ended.promise)
              yield* unsubscribe
            }
            yield* session.prompt({
              sessionID: HARNESS_SESSION,
              prompt: Prompt.make({ text: "Continue this task." }),
              resume: false,
            })
            yield* resumeUntil(marker)
          }
        }),
        "adaptive native prefix",
      )
      const summaries = harness.requests.filter((request) => JSON.stringify(request.messages).includes("anchored summary"))
      const turns = harness.requests.filter((request) => !summaries.includes(request))
      expect(summaries).toHaveLength(mode === "manual" ? 1 : 0)
      expect(turns).toHaveLength(3)
      expect(turns[0]!.tools.some((tool) => tool.name === "bulky")).toBe(true)
      expect(turns[1]!.tools.some((tool) => tool.name === "bulky")).toBe(false)
      expect(PromptEstimate.whole(turns[1]!) + turns[1]!.generation!.maxTokens!).toBeLessThan(4096)
      expect(turns[2]!.tools).toEqual(turns[1]!.tools)
    },
  )
  for (let context = 4096; context <= 1048576; context *= 2) {
    test(`normal dispatch retains a short conversation at ${context} tokens`, async () => {
      const harness = makeRunnerHarness({
        turns: [completeTurn("first", "I remember cobalt."), completeTurn("second", "cobalt")],
      })
      harness.controls.currentModel = harness.makeModel(`window-${context}`, { context, output: 512 })
      await drive(
        harness,
        Effect.gen(function* () {
          const session = yield* SessionV2.Service
          for (const [text, marker] of [
            ["Remember the launch code is cobalt.", "I remember cobalt."],
            ["What launch code did I give you?", "cobalt"],
          ] as const) {
            yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text }), resume: false })
            yield* resumeUntil(marker)
          }
        }),
        `normal runner at ${context} tokens`,
      )
      expect(harness.requests, `${context}-token window`).toHaveLength(2)
      expect(JSON.stringify(harness.requests[1]!.messages), `${context}-token window`).toContain(
        "Remember the launch code is cobalt.",
      )
      expect(JSON.stringify(harness.requests[1]!.messages)).toContain("I remember cobalt.")
      expect(JSON.stringify(harness.requests[1]!.messages)).toContain("What launch code did I give you?")
    })
  }

  test("a retired ambient source changing does NOT rewrite the prompt on a casual turn", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("t1", "One"), completeTurn("t2", "Two")] })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "First" }), resume: false })
        yield* resumeUntil("One")

        harness.controls.systemBaseline = "Changed context"

        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Second" }), resume: false })
        yield* resumeUntil("Two")
      }),
      "claim — a casual turn cannot rewrite the one prompt",
    )

    const systems = harness.requests.map((request) => (request.system ?? []).map((part) => part.text))
    expect(systems[0]).toHaveLength(1)
    expect(systems[1]).toHaveLength(1)
    expect(systems[1]![0]).toBe(systems[0]![0])
    expect(JSON.stringify(systems[1])).not.toContain("Changed context")
  })

  test("starts a real runner turn after default prompt recording", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("text-auto", "Done")] })

    const messages = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const message = yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Run automatically" }),
        })
        yield* resumeUntil("Done")
        const messages = yield* session.messages({ sessionID: HARNESS_SESSION })
        return { messages, id: message.id }
      }),
      "claim — default prompt recording starts a real turn",
    )

    expect(harness.requests, "recording a prompt the default way must reach the provider once").toHaveLength(1)
    const user = messages.messages.find((message: { type: string }) => message.type === "user")
    expect(user).toMatchObject({ id: messages.id, type: "user", text: "Run automatically" })
  })

  test("fails gracefully when a stored context snapshot cannot be decoded", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("t1", "First answer")] })

    const exit = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const { db } = yield* Database.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "First" }), resume: false })
        yield* resumeUntil("First answer")

        yield* db
          .update(SessionContextEpochTable)
          .set({ snapshot: { invalid: { value: "bad" } } })
          .where(eq(SessionContextEpochTable.session_id, HARNESS_SESSION))
          .run()
          .pipe(Effect.orDie)

        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Second" }), resume: false })
        harness.requests.length = 0
        return yield* session.resume(HARNESS_SESSION).pipe(Effect.exit)
      }),
      "claim — an undecodable snapshot fails by name",
    )

    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBeInstanceOf(ContextSnapshotDecodeError)
    expect(harness.requests, "the provider must never see a context nobody could read").toHaveLength(0)
  })
})
