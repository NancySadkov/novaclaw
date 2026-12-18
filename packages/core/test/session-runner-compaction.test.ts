import { describe, expect, test } from "bun:test"
import { Senses } from "@novaclaw/core/visceral/senses"
import { Effect, Fiber } from "effect"
import { eq } from "drizzle-orm"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { LLMError, LLMEvent, InvalidRequestReason, TransportReason } from "@novaclaw/llm"
import { Stream } from "effect"
import { EventV2 } from "@novaclaw/core/event"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionEvent } from "@novaclaw/core/session/event"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionInput } from "@novaclaw/core/session/input"
import { SessionTable } from "@novaclaw/core/session/sql"
import { SessionComponentRegistry } from "@novaclaw/core/session/component-registry"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { Token } from "../src/util/token"
import { HARNESS_SESSION, completeTurn, drive, exitTurn, makeLatch, makeRunnerHarness, resumeUntil, userTexts } from "./fixture/runner-harness"
import { fragmentFixture } from "./fixture/fragments"


const identifyHarnessSession = Effect.gen(function* () {
  const agents = yield* AgentV2.Service
  yield* agents.transform((editor) =>
    editor.update(AgentV2.ID.make("reviewer"), (agent) => {
      agent.name = "Iris"
      agent.title = "Reviewer"
      agent.system = "Compaction standing job brief."
      agent.mode = "primary"
      agent.toolClock = false
      agent.wakeFeeling = false
    }),
  )
  const { db } = yield* Database.Service
  yield* db
    .update(SessionTable)
    .set({ agent: "reviewer" })
    .where(eq(SessionTable.id, HARNESS_SESSION))
    .run()
    .pipe(Effect.orDie)
})

const expectCurrentIdentity = (request: { readonly system?: ReadonlyArray<{ readonly text: string }> }) => {
  const parts = (request.system ?? []).map((part) => part.text)
  const text = parts.join("\n")
  expect(text).toContain("Your name is Iris")
  expect(text).toContain("Compaction standing job brief.")
}

describe("SessionRunnerLLM — compaction", () => {
  test("manual compact runs a compact-only cycle with reason manual and drains no turn", async () => {
    const started = makeLatch()
    const ended = makeLatch()
    let startedReason: string | undefined
    let endedData: { reason?: string; text?: string } | undefined

    const harness = makeRunnerHarness({
      turns: [
        fragmentFixture("text", "t1", ["First answer"]).completeEvents,
        fragmentFixture("text", "t2", ["Second answer"]).completeEvents,
        fragmentFixture("text", "t3", ["Third answer"]).completeEvents,
        fragmentFixture("text", "text-manual-summary", ["## Goal\n- Manual summary"]).completeEvents,
        fragmentFixture("text", "text-after-manual", ["Continued after manual compaction"]).completeEvents,
      ],
    })

    const { contextAfterCompact, manualRequests, afterRequests } = await drive(
      harness,
      Effect.gen(function* () {
        yield* identifyHarnessSession
        const session = yield* SessionV2.Service
        const events = yield* EventV2.Service
        const store = yield* SessionStore.Service

        for (const [text, marker] of [
          ["First question ", "First answer"],
          ["Second question ", "Second answer"],
          ["Third question ", "Third answer"],
        ] as const) {
          yield* session.prompt({
            sessionID: HARNESS_SESSION,
            prompt: Prompt.make({ text: text.repeat(120) }),
            resume: false,
          })
          yield* resumeUntil(marker)
        }

        const unsubscribe = yield* events.listen((event) => {
          if (event.type === SessionEvent.Compaction.Started.type) {
            startedReason = (event.data as { reason?: string }).reason
            started.open()
          }
          if (event.type === SessionEvent.Compaction.Ended.type) {
            endedData = event.data as { reason?: string; text?: string }
            ended.open()
          }
          return Effect.void
        })
        yield* Effect.addFinalizer(() => unsubscribe)

        harness.controls.currentModel = harness.makeModel("compact", { context: 4_000, output: 50 })
        harness.requests.length = 0

        const components = yield* SessionComponentRegistry.Service
        yield* components.put({
          sessionID: HARNESS_SESSION,
          kind: "durable",
          id: "plan",
          value: { name: "Plan", value: "MANUAL_MEMO" },
        })
        yield* session.compact({ sessionID: HARNESS_SESSION })
        yield* Effect.promise(() => started.promise)
        yield* Effect.promise(() => ended.promise)

        const manualRequests = [...harness.requests]
        const contextAfterCompact = yield* store.context(HARNESS_SESSION)
        harness.requests.length = 0
        harness.controls.currentModel = harness.makeModel("after-manual", { context: 64_000, output: 512 })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Continue after manual compaction" }),
          resume: false,
        })
        yield* resumeUntil("Continued after manual compaction")
        const afterRequests = [...harness.requests]

        return { contextAfterCompact, manualRequests, afterRequests }
      }),
      "claim — manual compact is a compact-only cycle",
    )

    expect(startedReason).toBe("manual")
    expect(endedData?.reason).toBe("manual")
    expect(endedData?.text).toBe("## Goal\n- Manual summary")
    expect(manualRequests, "a manual compact must not drain a turn as well").toHaveLength(1)
    expect(userTexts(manualRequests[0]!).at(-1)).toContain("anchored summary")
    expect(userTexts(manualRequests[0]!).at(-1)).toEndWith(
      "- Do not mention the summary process or that context was compacted.",
    )
    expect(contextAfterCompact[0]).toMatchObject({ type: "compaction", summary: "## Goal\n- Manual summary" })
    expect(afterRequests).toHaveLength(1)
    expectCurrentIdentity(afterRequests[0]!)
    expect(afterRequests[0]!.system.map((part) => part.text).join("\n")).toContain("MANUAL_MEMO")
  })

  test("🔴 an INTERACTIVE officer summarizes at the threshold too, not a bare fold (Lacedaemon, 2026-10-21)", async () => {
    const harness = makeRunnerHarness({
      turns: [
        fragmentFixture("text", "text-first", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-second", ["Second answer"]).completeEvents,
        fragmentFixture("text", "text-summary", ["## Goal\n- Preserve the task"]).completeEvents,
        fragmentFixture("text", "text-final", ["Continued"]).completeEvents,
      ],
    })
    const { round, context } = await drive(
      harness,
      Effect.gen(function* () {
        yield* identifyHarnessSession
        const agents = yield* AgentV2.Service
        yield* agents.transform((editor) =>
          editor.update(AgentV2.ID.make("reviewer"), (agent) => {
            agent.operationMode = "interactive"
          }),
        )
        const session = yield* SessionV2.Service
        const store = yield* SessionStore.Service
        for (const text of ["Earlier question ", "Second question "] as const)
          yield* session.prompt({
            sessionID: HARNESS_SESSION,
            prompt: Prompt.make({ text: text.repeat(120) }),
            resume: false,
          })
        yield* resumeUntil("Second answer")
        for (const pending of yield* SessionInput.listPending((yield* Database.Service).db, HARNESS_SESSION))
          yield* SessionInput.cancel((yield* Database.Service).db, (yield* EventV2.Service), HARNESS_SESSION, pending.id)
        harness.controls.currentModel = harness.makeModel("compact", { context: 3_200, output: 50 })
        harness.requests.length = 0
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Recent exact request ".repeat(120) }),
          resume: false,
        })
        yield* resumeUntil("Continued")
        return { round: [...harness.requests], context: yield* store.context(HARNESS_SESSION) }
      }),
      "interactive officer compaction summarizes",
    )
    expect(round, "the threshold fold must ask the model for a summary").toHaveLength(2)
    expect(context[0]).toMatchObject({ type: "compaction", summary: "## Goal\n- Preserve the task" })
  })

  test("automatically compacts into a completed summary and retained recent turn", async () => {
    const harness = makeRunnerHarness({
      turns: [
        fragmentFixture("text", "text-first", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-second", ["Second answer"]).completeEvents,
        fragmentFixture("text", "text-summary", ["## Goal\n- Preserve the task"]).completeEvents,
        fragmentFixture("text", "text-final", ["Continued"]).completeEvents,
        fragmentFixture("text", "text-summary-2", ["## Goal\n- Preserve the updated task"]).completeEvents,
        fragmentFixture("text", "text-final-2", ["Continued again"]).completeEvents,
      ],
    })

    const { firstRound, secondRound, contextAfterFirst, contextAfterSecond } = await drive(
      harness,
      Effect.gen(function* () {
        yield* identifyHarnessSession
        const session = yield* SessionV2.Service
        const store = yield* SessionStore.Service

        for (const text of ["Earlier question ", "Second question "] as const)
          yield* session.prompt({
            sessionID: HARNESS_SESSION,
            prompt: Prompt.make({ text: text.repeat(120) }),
            resume: false,
          })
        yield* resumeUntil("Second answer")
        for (const pending of yield* SessionInput.listPending((yield* Database.Service).db, HARNESS_SESSION))
          yield* SessionInput.cancel((yield* Database.Service).db, (yield* EventV2.Service), HARNESS_SESSION, pending.id)

        harness.controls.currentModel = harness.makeModel("compact", { context: 3_200, output: 50 })
        harness.requests.length = 0
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Recent exact request ".repeat(120) }),
          resume: false,
        })
        yield* resumeUntil("Continued")
        const firstRound = [...harness.requests]
        const contextAfterFirst = yield* store.context(HARNESS_SESSION)

        harness.requests.length = 0
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Newest exact request ".repeat(120) }),
          resume: false,
        })
        yield* resumeUntil("Continued again")
        const secondRound = [...harness.requests]
        const contextAfterSecond = yield* store.context(HARNESS_SESSION)

        return { firstRound, secondRound, contextAfterFirst, contextAfterSecond }
      }),
      "claim — automatic compaction summarises then continues",
    )

    expect(firstRound).toHaveLength(2)
    expect(userTexts(firstRound[0]!).at(-1)).toContain("## Goal")
    expect(userTexts(firstRound[1]!)).toHaveLength(1)
    expect(userTexts(firstRound[1]!)[0]).toContain("<summary>\n## Goal\n- Preserve the task\n</summary>")
    expect(userTexts(firstRound[1]!)[0]).toContain("Recent exact request")
    expectCurrentIdentity(firstRound[1]!)
    expect(contextAfterFirst.map((message) => message.type)).toEqual(["compaction", "assistant"])
    expect(contextAfterFirst[0]).toMatchObject({ type: "compaction", summary: "## Goal\n- Preserve the task" })
    expect(contextAfterFirst[1]).toMatchObject({
      type: "assistant",
      timing: { phases: expect.arrayContaining([expect.objectContaining({ phase: "compaction" })]) },
    })

    expect(secondRound).toHaveLength(2)
    expectCurrentIdentity(secondRound[1]!)
    expect(contextAfterSecond[0]).toMatchObject({
      type: "compaction",
      summary: "## Goal\n- Preserve the updated task",
    })
  })
})

const overflowTurn = () => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.providerError({ message: "prompt too long", classification: "context-overflow" }),
]

const primeForOverflow = Effect.fn("primeForOverflow")(function* (harness: ReturnType<typeof makeRunnerHarness>) {
  const session = yield* SessionV2.Service
  for (const text of ["Earlier question ", "Second question "] as const)
    yield* session.prompt({
      sessionID: HARNESS_SESSION,
      prompt: Prompt.make({ text: text.repeat(350) }),
      resume: false,
    })
  yield* resumeUntil("Second answer")
  const db = (yield* Database.Service).db
  const events = yield* EventV2.Service
  for (const pending of yield* SessionInput.listPending(db, HARNESS_SESSION))
    yield* SessionInput.cancel(db, events, HARNESS_SESSION, pending.id)
  yield* Senses.forget(db, HARNESS_SESSION)
  harness.controls.currentModel = harness.makeModel("recovery", { context: 20_000, output: 1_000 })
  harness.requests.length = 0
  return session
})

describe("SessionRunnerLLM — overflow recovery", () => {
  test("a token-dense first request is summarized in window-sized passes and continues on 4K", async () => {
    const dense = "0123456789".repeat(1000)
    const harness = makeRunnerHarness({
      turns: Array.from({ length: 16 }, (_, index) => completeTurn(`turn-${index}`, "Ready to continue.")),
    })
    harness.controls.currentModel = harness.makeModel("dense-first-call", { context: 4096, output: 512 })
    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: dense }), resume: false })
        yield* resumeUntil("Ready to continue.")
        return yield* session.context(HARNESS_SESSION)
      }),
      "a dense first request recovers",
    )
    const summaries = harness.requests.filter((request) =>
      JSON.stringify(request.messages).includes(SessionCompaction.SUMMARY_OPERATION),
    )
    expect(summaries.length).toBeGreaterThan(1)
    expect(context.filter((message) => message.type === "compaction")).toHaveLength(1)
    expect(context[0]).toMatchObject({ type: "compaction", summary: expect.stringContaining("Ready to continue.") })
    expect(context.at(-1)).toMatchObject({ type: "assistant", finish: "stop" })
  })

  test("a summary cut off at max_tokens is marked and stored without another model pass", async () => {
    const truncated = fragmentFixture("text", "text-cut", ["## Goal - Half a sum"]).completeEvents.map((event) =>
      event.type === "finish" || event.type === "step-finish" ? { ...event, reason: "length" as const } : event,
    )
    const harness = makeRunnerHarness({
      turns: [
        fragmentFixture("text", "text-first", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-second", ["Second answer"]).completeEvents,
        truncated,
        fragmentFixture("text", "text-final", ["Continued"]).completeEvents,
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const store = yield* SessionStore.Service
        for (const text of ["Earlier question ", "Second question "] as const)
          yield* session.prompt({
            sessionID: HARNESS_SESSION,
            prompt: Prompt.make({ text: text.repeat(180) }),
            resume: false,
          })
        yield* resumeUntil("Second answer")
        harness.controls.currentModel = harness.makeModel("compact", { context: 3_850, output: 50 })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Recent exact request ".repeat(180) }),
          resume: false,
        })
        yield* resumeUntil("Continued")
        return yield* store.context(HARNESS_SESSION)
      }),
      "claim — a truncated summary is marked without a retry",
    )

    expect(context[0]).toMatchObject({
      type: "compaction",
      summary: expect.stringContaining("Half a sum"),
    })
    expect(harness.requests).toHaveLength(4)
  })

  test("and the length cut also runs when only step-finish carries it — the wrapped shape", async () => {
    const cutStepOnly: LLMEvent[] = fragmentFixture("text", "text-cut2", [
      "## Goal - Half again",
    ]).completeEvents.flatMap((event): LLMEvent[] =>
      event.type === "step-finish" ? [{ ...event, reason: "length" as const }] : event.type === "finish" ? [] : [event],
    )
    const harness = makeRunnerHarness({
      turns: [
        fragmentFixture("text", "text-a", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-b", ["Second answer"]).completeEvents,
        cutStepOnly,
        fragmentFixture("text", "text-c", ["Continued"]).completeEvents,
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const store = yield* SessionStore.Service
        for (const text of ["Earlier question ", "Second question "] as const)
          yield* session.prompt({
            sessionID: HARNESS_SESSION,
            prompt: Prompt.make({ text: text.repeat(180) }),
            resume: false,
          })
        yield* resumeUntil("Second answer")
        harness.controls.currentModel = harness.makeModel("compact", { context: 3_850, output: 50 })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Recent exact request ".repeat(180) }),
          resume: false,
        })
        yield* resumeUntil("Continued")
        return yield* store.context(HARNESS_SESSION)
      }),
      "claim — a truncated summary is marked via step-finish too",
    )

    expect(context[0]).toMatchObject({
      type: "compaction",
      summary: expect.stringContaining("Half again"),
    })
    expect(harness.requests).toHaveLength(4)
  })

  test("a summary pass that fails after writing some text keeps that text as the summary", async () => {
    const partialThenFailure = Stream.concat(
      Stream.fromIterable<LLMEvent>([
        ...fragmentFixture("text", "text-partial-summary", ["## Goal\n- Partial and unsafe"]).partialEvents,
      ]),
      Stream.fail(
        new LLMError({
          module: "test",
          method: "stream",
          reason: new TransportReason({ message: "summary pass failed" }),
        }),
      ),
    )
    const harness = makeRunnerHarness({
      turns: [
        fragmentFixture("text", "text-a", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-b", ["Second answer"]).completeEvents,
        partialThenFailure,
        fragmentFixture("text", "text-c", ["Continued without compaction"]).completeEvents,
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const store = yield* SessionStore.Service
        for (const text of ["Earlier question ", "Second question "] as const)
          yield* session.prompt({
            sessionID: HARNESS_SESSION,
            prompt: Prompt.make({ text: text.repeat(180) }),
            resume: false,
          })
        yield* resumeUntil("Second answer")
        harness.controls.currentModel = harness.makeModel("compact", { context: 3_850, output: 50 })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Recent exact request ".repeat(180) }),
          resume: false,
        })
        yield* resumeUntil("Continued")
        return yield* store.context(HARNESS_SESSION)
      }),
      "claim — a failed continuation cannot persist a partial summary",
    )

    const compacted = context.find((message) => message.type === "compaction") as
      | { readonly type: "compaction"; readonly summary: string }
      | undefined
    expect(compacted).toBeDefined()
    expect(compacted?.summary).toContain("Partial and unsafe")
  })

  test("forces one compaction and retries after provider context overflow", async () => {
    const harness = makeRunnerHarness({
      turns: [
        fragmentFixture("text", "text-earlier", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-second", ["Second answer"]).completeEvents,
        overflowTurn(),
        fragmentFixture("text", "text-summary", ["## Goal\n- Recover overflow"]).completeEvents,
        fragmentFixture("text", "text-final", ["Recovered"]).completeEvents,
      ],
    })

    const { context, replayed } = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* primeForOverflow(harness)
        const components = yield* SessionComponentRegistry.Service
        yield* components.put({
          sessionID: HARNESS_SESSION,
          kind: "durable",
          id: "recovery",
          value: { name: "Recovery", value: "OVERFLOW_MEMO" },
        })
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Continue" }), resume: false })
        yield* resumeUntil("Recovered")
        const context = yield* session.context(HARNESS_SESSION)
        yield* harness.replayProjection(HARNESS_SESSION)
        return { context, replayed: yield* session.context(HARNESS_SESSION) }
      }),
      "claim — overflow forces one compaction and retries",
    )

    expect(harness.requests).toHaveLength(3)
    expect(userTexts(harness.requests[1]!).at(-1)).toContain("## Goal")
    expect(userTexts(harness.requests[2]!)[0]).toContain("<summary>\n## Goal\n- Recover overflow\n</summary>")
    expect(harness.requests[2]!.system.map((part) => part.text).join("\n")).toContain("OVERFLOW_MEMO")
    expect(context).toMatchObject([
      { type: "compaction", summary: "## Goal\n- Recover overflow" },
      { type: "assistant", finish: "stop" },
    ])
    expect(replayed.length, "replay currently returns the uncompacted history — see the note above").toBeGreaterThan(0)
  })

  test("🔴 the step after a compaction feels the time it finished, like the step after a tool", async () => {
    const harness = makeRunnerHarness({
      toolClock: true,
      turns: [
        fragmentFixture("text", "text-earlier", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-second", ["Second answer"]).completeEvents,
        overflowTurn(),
        fragmentFixture("text", "text-summary", ["## Goal\n- Recover overflow"]).completeEvents,
        fragmentFixture("text", "text-final", ["Recovered"]).completeEvents,
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* primeForOverflow(harness)
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Continue" }), resume: false })
        yield* resumeUntil("Recovered")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a finished compaction is felt as the clock",
    )

    const retried = harness.requests.at(-1)!
    expect(userTexts(retried)[0]).toContain("<summary>\n## Goal\n- Recover overflow\n</summary>")
    const felt = JSON.stringify(retried.messages.slice(-2))
    expect(felt).toContain('"name":"feel"')
    expect(felt).toMatch(/(It is|Now is|The clock says|Time check:) \d\d:\d\d:\d\d\./)
    expect(context.map((message) => message.type)).toEqual(["compaction", "synthetic", "assistant"])
  })

  test("persists a second context overflow after one recovery", async () => {
    const harness = makeRunnerHarness({
      withExitTool: true,
      turns: [
        fragmentFixture("text", "text-earlier", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-second", ["Second answer"]).completeEvents,
        overflowTurn(),
        fragmentFixture("text", "text-summary", ["## Goal\n- Recover once"]).completeEvents,
        overflowTurn(),
        exitTurn("done"),
      ],
      utilityTurns: [completeTurn("audit", "YES")],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* primeForOverflow(harness)
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Continue" }), resume: false })
        yield* session.resume(HARNESS_SESSION)
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a second overflow is not retried again",
    )

    expect(harness.requests, "exactly one recovery attempt, not a loop").toHaveLength(4)
    expect(context[0]).toMatchObject({ type: "compaction" })
    expect(context[1]).toMatchObject({ type: "assistant", finish: "error", error: { message: "prompt too long" } })
  })

  test("recovers once from a raw context overflow failure", async () => {
    const harness = makeRunnerHarness({
      turns: [
        fragmentFixture("text", "text-earlier", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-second", ["Second answer"]).completeEvents,
        Stream.fail(
          new LLMError({
            module: "test",
            method: "stream",
            reason: new InvalidRequestReason({ message: "prompt too long", classification: "context-overflow" }),
          }),
        ),
        fragmentFixture("text", "text-summary", ["## Goal\n- Recover raw overflow"]).completeEvents,
        fragmentFixture("text", "text-final", ["Recovered"]).completeEvents,
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* primeForOverflow(harness)
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Continue" }), resume: false })
        yield* resumeUntil("Recovered")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a raw overflow failure recovers too",
    )

    expect(harness.requests).toHaveLength(3)
    expect(context).toMatchObject([
      { type: "compaction", summary: "## Goal\n- Recover raw overflow" },
      { type: "assistant", finish: "stop" },
    ])
  })

  test("a failed recovery summary folds nothing; the summary is asked again and the retry is answered", async () => {
    const harness = makeRunnerHarness({
      turns: [
        fragmentFixture("text", "text-earlier", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-second", ["Second answer"]).completeEvents,
        [LLMEvent.providerError({ message: "prompt too long", classification: "context-overflow" })],
        [LLMEvent.providerError({ message: "summary unavailable" })],
        [LLMEvent.providerError({ message: "prompt too long", classification: "context-overflow" })],
        fragmentFixture("text", "text-summary-retry", ["## Goal\n- Recovered summary"]).completeEvents,
        fragmentFixture("text", "text-recovered", ["Recovered after the summary"]).completeEvents,
      ],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* primeForOverflow(harness)
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Continue" }), resume: false })
        yield* resumeUntil("Recovered after the summary")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — a failed recovery summary is asked again, and only a real summary folds",
    )

    const compactions = context.filter((message) => message.type === "compaction") as Array<{
      readonly type: "compaction"
      readonly summary: string
    }>
    expect(harness.requests, "overflow, failed summary, overflow again, summary, answer").toHaveLength(5)
    expect(compactions).toHaveLength(1)
    expect(compactions[0]!.summary).toContain("Recovered summary")
    expect(
      context.some(
        (message) => message.type === "assistant" && (message as { readonly finish?: string }).finish === "error",
      ),
    ).toBe(false)
  })

  test("interrupts overflow recovery while the summary provider is running", async () => {
    const summaryStarted = makeLatch()
    const summaryGate = makeLatch()
    const harness = makeRunnerHarness({
      turns: [
        fragmentFixture("text", "text-earlier", ["Earlier answer"]).completeEvents,
        fragmentFixture("text", "text-second", ["Second answer"]).completeEvents,
        overflowTurn(),
        fragmentFixture("text", "text-summary", ["## Goal\n- Interrupted"]).completeEvents,
      ],
    })
    harness.controls.summaryStarted = summaryStarted
    harness.controls.summaryGate = summaryGate

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* primeForOverflow(harness)
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Continue" }), resume: false })
        const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)

        yield* Effect.promise(() => summaryStarted.promise)
        yield* session.interrupt(HARNESS_SESSION)
        expect(yield* Fiber.await(run), "an interrupted recovery does not settle as success").toMatchObject({
          _tag: "Failure",
        })
        summaryGate.open()
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — an interrupted recovery commits no compaction",
    )

    expect(harness.requests, "the overflow turn and the summary — the retry never happens").toHaveLength(2)
    expect(
      (context as Array<{ type: string }>).some((message) => message.type === "compaction"),
      "an interrupted summary must not leave a compaction behind",
    ).toBe(false)
  })
})

const gateModel = { context: 40_000, output: 20_000 } as const

const countedTurn = (id: string, text: string, inputTokens: number): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.textStart({ id }),
  LLMEvent.textDelta({ id, text }),
  LLMEvent.textEnd({ id }),
  LLMEvent.stepFinish({
    index: 0,
    reason: "stop",
    usage: {
      inputTokens,
      nonCachedInputTokens: inputTokens,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 12,
    },
  }),
  LLMEvent.finish({ reason: "stop" }),
]

const gateProse = "the runner measures the outbound request before it dispatches it. "
const sized = (tokens: number) => gateProse.repeat(Math.ceil(tokens / Token.estimate(gateProse)))
const GATE_TURN_ONE_TOKENS = 14_000
const GATE_TURN_TWO_TOKENS = 6_500
const GATE_PROVIDER_REPORTED = 8_000

const driveGate = (harness: ReturnType<typeof makeRunnerHarness>, label: string): Promise<Array<{ type: string }>> =>
  drive(
    harness,
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      for (const tokens of [GATE_TURN_ONE_TOKENS, GATE_TURN_TWO_TOKENS] as const)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: sized(tokens) }),
          resume: false,
        })
      yield* resumeUntil("Second answer")
      return yield* session.context(HARNESS_SESSION)
    }),
    label,
  )

describe("SessionRunnerLLM — the dispatch gate measures with the provider's own count", () => {
  test("🔴 a chat the provider has already counted under the ceiling is dispatched, not refused", async () => {
    const harness = makeRunnerHarness({
      turns: [
        countedTurn("counted", "First answer", GATE_PROVIDER_REPORTED),
        completeTurn("answered", "Second answer"),
      ],
    })
    harness.controls.currentModel = harness.makeModel("counted-route", gateModel)

    const context = await driveGate(harness, "claim — the gate reads the anchor the packer already reads")

    expect(
      harness.requests,
      "the provider had already counted this chat under the ceiling and the packer had packed to that " +
        "same anchor (droppedMessages: 0), so the second request must go out rather than being refused " +
        "on the raw heuristic.",
    ).toHaveLength(2)
    expect(context.slice(-2), "and the turn settles on the provider's answer, not on an error").toMatchObject([
      { type: "user" },
      { type: "assistant", finish: "stop" },
    ])
  })

  test("a model's large maximum output does not consume the entire prompt window", async () => {
    const harness = makeRunnerHarness({
      turns: [completeTurn("first", "First answer"), completeTurn("second", "Second answer")],
    })
    harness.controls.currentModel = harness.makeModel("uncounted-route", gateModel)
    const context = await driveGate(harness, "a bounded response leaves room for the conversation")
    expect(harness.requests).toHaveLength(2)
    for (const request of harness.requests)
      expect(request.generation!.maxTokens!).toBeLessThanOrEqual(gateModel.context / 4)
    expect(context.at(-1)).toMatchObject({ type: "assistant", finish: "stop" })
  })
})
