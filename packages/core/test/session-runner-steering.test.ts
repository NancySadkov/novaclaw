import { describe, expect, test } from "bun:test"
import { Effect, Fiber } from "effect"
import { LLMError, LLMEvent, TransportReason } from "@novaclaw/llm"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionInput } from "@novaclaw/core/session/input"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { Prompt } from "@novaclaw/core/session/prompt"
import { applySteerProvenance } from "@novaclaw/core/session/steer-provenance"
import { HARNESS_SESSION, drive, interruptAfter, makeLatch, makeRunnerHarness, resumeUntil, userTexts } from "./fixture/runner-harness"


const replyTurn = (id: string, text: string) => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.textStart({ id }),
  LLMEvent.textDelta({ id, text }),
  LLMEvent.textEnd({ id }),
  LLMEvent.stepFinish({ index: 0, reason: "stop" }),
  LLMEvent.finish({ reason: "stop" }),
]

const waitForRequests = (harness: ReturnType<typeof makeRunnerHarness>, count: number) =>
  Effect.gen(function* () {
    while (harness.requests.length < count) yield* Effect.yieldNow
  })

describe("SessionRunnerLLM — steering", () => {
  test("steers an active provider turn with newly recorded prompts", async () => {
    const streamStarted = makeLatch()
    const streamGate = makeLatch()
    const harness = makeRunnerHarness({ turns: [replyTurn("text-1", "Working"), replyTurn("text-2", "Changed")] })
    harness.controls.streamStarted = streamStarted
    harness.controls.streamGate = streamGate

    const types = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Start working" }),
          resume: false,
        })

        const first = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => streamStarted.promise)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Change direction" }),
          delivery: "steer",
        })

        yield* interruptAfter("Changed", () => streamGate.open())
        yield* Fiber.await(first)

        return (yield* session.context(HARNESS_SESSION)).map((message) => message.type)
      }),
      "claim — steering an active turn",
    )

    expect(harness.requests).toHaveLength(2)
    expect(userTexts(harness.requests[0]!), "the turn already in flight must not be rewritten").toEqual([
      "Start working",
    ])
    expect(userTexts(harness.requests[1]!), "the steer reaches the NEXT turn").toEqual([
      "Start working",
      "Change direction",
    ])
    expect(types).toEqual(["user", "assistant", "user", "assistant"])
  })

  test("joins concurrent resume calls into one active provider run", async () => {
    const streamStarted = makeLatch()
    const streamGate = makeLatch()
    const harness = makeRunnerHarness({ turns: [replyTurn("text-once", "Once")] })
    harness.controls.streamStarted = streamStarted
    harness.controls.streamGate = streamGate

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Run once" }), resume: false })

        const first = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => streamStarted.promise)
        const second = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.yieldNow

        expect(harness.requests, "a concurrent resume must join, not fork a second run").toHaveLength(1)

        yield* interruptAfter("Once", () => streamGate.open())
        yield* Fiber.await(first)
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — concurrent resumes join one run",
    )

    expect(harness.requests).toHaveLength(1)
    expect(context).toMatchObject([
      { type: "user", text: "Run once" },
      { type: "assistant", finish: "stop", content: [{ type: "text", id: "text-once", text: "Once" }] },
    ])
  })

  test("coalesces multiple active steering prompts into one continuation turn", async () => {
    const streamStarted = makeLatch()
    const streamGate = makeLatch()
    const harness = makeRunnerHarness({
      turns: [replyTurn("text-1", "Working"), replyTurn("text-2", "Adjusted")],
    })
    harness.controls.streamStarted = streamStarted
    harness.controls.streamGate = streamGate

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Start working" }),
          resume: false,
        })

        const first = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => streamStarted.promise)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "First steer" }),
          delivery: "steer",
        })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Second steer" }),
          delivery: "steer",
        })

        yield* interruptAfter("Adjusted", () => streamGate.open())
        yield* Fiber.await(first)

        expect(harness.requests, "two steers coalesce into ONE continuation").toHaveLength(2)
        expect(userTexts(harness.requests[1]!)).toEqual(["Start working", "First steer", "Second steer"])

        yield* (yield* SessionExecution.Service).wake(HARNESS_SESSION)
        yield* Effect.yieldNow
      }),
      "claim — steers coalesce into one continuation",
    )

    expect(harness.requests, "a wake after coalescing must find nothing left to do").toHaveLength(2)
  })

  test("promotes queued inputs one at a time in FIFO order", async () => {
    const streamStarted = makeLatch()
    const streamGate = makeLatch()
    const harness = makeRunnerHarness({
      turns: [replyTurn("t1", "One"), replyTurn("t2", "Two"), replyTurn("t3", "Three")],
    })
    harness.controls.streamStarted = streamStarted
    harness.controls.streamGate = streamGate

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Start working" }),
          resume: false,
        })

        const first = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => streamStarted.promise)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Queue first" }),
          delivery: "queue",
        })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Queue second" }),
          delivery: "queue",
        })
        yield* interruptAfter("Three", () => streamGate.open())
        yield* Fiber.await(first)
      }),
      "claim — queued inputs promote FIFO, one at a time",
    )

    expect(harness.requests, "each queued item gets its OWN turn").toHaveLength(3)
    expect(userTexts(harness.requests[0]!)).toEqual(["Start working"])
    expect(userTexts(harness.requests[1]!)).toEqual(["Start working", "Queue first"])
    expect(userTexts(harness.requests[2]!)).toEqual(["Start working", "Queue first", "Queue second"])
  })

  test("coalesces steers at the next queued user boundary without delaying the user", async () => {
    const firstGate = makeLatch()
    const secondGate = makeLatch()
    const harness = makeRunnerHarness({
      turns: [replyTurn("t1", "One"), replyTurn("t2", "Two"), replyTurn("t3", "Three"), replyTurn("t4", "Four")],
    })
    harness.controls.streamGate = firstGate

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Start working" }),
          resume: false,
        })

        const first = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* waitForRequests(harness, 1)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Queue first" }),
          delivery: "queue",
        })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Queue second" }),
          delivery: "queue",
        })

        harness.controls.streamGate = secondGate
        firstGate.open()
        yield* waitForRequests(harness, 2)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Steer before next queued input" }),
          delivery: "steer",
        })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Also steer before next queued input" }),
          delivery: "steer",
        })
        yield* interruptAfter("Three", () => secondGate.open())
        yield* Fiber.await(first)
      }),
      "claim — steers coalesce without delaying queued user input",
    )

    expect(harness.requests).toHaveLength(3)
    expect(userTexts(harness.requests[0]!)).toEqual(["Start working"])
    expect(userTexts(harness.requests[1]!)).toEqual(["Start working", "Queue first"])
    expect(userTexts(harness.requests[2]!)).toEqual([
      "Start working",
      "Queue first",
      "Queue second",
      "Steer before next queued input",
      "Also steer before next queued input",
    ])
  })

  test("promotes queued input at the next settled reasoning or tool boundary", async () => {
    const streamStarted = makeLatch()
    const streamGate = makeLatch()
    const harness = makeRunnerHarness({
      turns: [
        [
          LLMEvent.stepStart({ index: 0 }),
          LLMEvent.toolCall({ id: "call-echo", name: "echo", input: { text: "hello" } }),
          LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
          LLMEvent.finish({ reason: "tool-calls" }),
        ],
        replyTurn("t2", "Queued work"),
      ],
    })
    harness.controls.streamStarted = streamStarted
    harness.controls.streamGate = streamGate

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Start working" }),
          resume: false,
        })

        const first = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => streamStarted.promise)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Review the workers before continuing" }),
          delivery: "queue",
        })
        yield* interruptAfter("Queued work", () => streamGate.open())
        yield* Fiber.await(first)
      }),
      "claim — queued user input preempts autonomous continuation at the safe boundary",
    )

    expect(harness.requests).toHaveLength(2)
    expect(userTexts(harness.requests[0]!)).toEqual(["Start working"])
    expect(userTexts(harness.requests[1]!), "the first safe turn must carry the queued user message").toEqual([
      "Start working",
      "Review the workers before continuing",
    ])
  })

  test("promotes the first queued input when woken while idle", async () => {
    const harness = makeRunnerHarness({ turns: [replyTurn("t1", "Picked it up")] })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Wait in queue" }),
          delivery: "queue",
          resume: false,
        })
        yield* (yield* SessionExecution.Service).wake(HARNESS_SESSION)
        yield* waitForRequests(harness, 1)
      }),
      "claim — a wake while idle promotes the first queued input",
    )

    expect(harness.requests).toHaveLength(1)
    expect(userTexts(harness.requests[0]!)).toEqual(["Wait in queue"])
  })

  const durableAcrossInterrupt = (delivery: "queue" | "steer", text: string) =>
    async function () {
      const streamStarted = makeLatch()
      const streamGate = makeLatch()
      const harness = makeRunnerHarness({ turns: [[], replyTurn("t2", "Resumed")] })
      harness.controls.streamStarted = streamStarted
      harness.controls.streamGate = streamGate

      await drive(
        harness,
        Effect.gen(function* () {
          const session = yield* SessionV2.Service
          const { db } = yield* Database.Service
          yield* session.prompt({
            sessionID: HARNESS_SESSION,
            prompt: Prompt.make({ text: "Interrupt current work" }),
            resume: false,
          })

          const run = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
          yield* Effect.promise(() => streamStarted.promise)
          yield* session.prompt({
            sessionID: HARNESS_SESSION,
            prompt: Prompt.make({ text }),
            delivery,
          })

          yield* session.interrupt(HARNESS_SESSION)
          expect(yield* Fiber.await(run), "an interrupted run FAILS").toMatchObject({ _tag: "Failure" })
          expect(harness.requests).toHaveLength(1)
          expect(
            yield* SessionInput.hasPending(db, HARNESS_SESSION, delivery),
            `${delivery} input must survive the interrupted run that accepted it`,
          ).toBe(true)

          const resumed = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
          yield* waitForRequests(harness, 2)
          yield* interruptAfter("Resumed", () => streamGate.open())
          yield* Fiber.await(resumed)
        }),
        `claim — durable ${delivery} input survives interruption`,
      )

      expect(harness.requests).toHaveLength(2)
      expect(userTexts(harness.requests[0]!)).toEqual(["Interrupt current work"])
      expect(userTexts(harness.requests[1]!), "and reaches the turn after the resume").toEqual([
        "Interrupt current work",
        text,
      ])
    }

  test(
    "preserves durable queued input for a later wake after interruption",
    durableAcrossInterrupt("queue", "Run after interrupt"),
  )

  test(
    "preserves durable steering input for a later resume after interruption",
    durableAcrossInterrupt("steer", "Steer after interrupt"),
  )

  test("promotes queued input after steering continuation ends", async () => {
    const harness = makeRunnerHarness({ turns: [replyTurn("t1", "Steering"), replyTurn("t2", "Queued")] })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Start steering" }),
          delivery: "steer",
          resume: false,
        })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Queue for later" }),
          delivery: "queue",
          resume: false,
        })
        yield* resumeUntil("Queued")
      }),
      "claim — queued input follows the steering continuation",
    )

    expect(harness.requests).toHaveLength(2)
    expect(userTexts(harness.requests[0]!), "an already-waiting queued item does not join turn 1").toEqual([
      "Start steering",
    ])
    expect(userTexts(harness.requests[1]!)).toEqual(["Start steering", "Queue for later"])
  })

  test("runs different sessions concurrently", async () => {
    const otherSession = SessionV2.ID.make("ses_harness_other")
    const streamStarted = makeLatch()
    const streamGate = makeLatch()
    const harness = makeRunnerHarness({ turns: [replyTurn("t1", "First"), replyTurn("t2", "Second")] })
    harness.controls.streamStarted = streamStarted
    harness.controls.streamGate = streamGate

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* harness.seedSession(otherSession)
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Run first" }), resume: false })
        yield* session.prompt({ sessionID: otherSession, prompt: Prompt.make({ text: "Run second" }), resume: false })

        const first = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => streamStarted.promise)
        const second = yield* session.resume(otherSession).pipe(Effect.forkChild)
        yield* waitForRequests(harness, 2)

        expect(harness.requests, "the second session must not wait for the first").toHaveLength(2)
        expect(harness.requests.map((request) => request.providerOptions?.openai?.promptCacheKey)).toEqual([
          HARNESS_SESSION,
          otherSession,
        ])

        yield* interruptAfter("First", () => streamGate.open())
        yield* session.interrupt(otherSession)
        yield* Fiber.await(first)
        yield* Fiber.await(second)
      }),
      "claim — different sessions run concurrently",
    )

    expect(harness.requests).toHaveLength(2)
  })

  test("fans out one failed run and allows a later retry", async () => {
    const streamStarted = makeLatch()
    const streamGate = makeLatch()
    const failure = new LLMError({
      module: "test",
      method: "stream",
      reason: new TransportReason({ message: "Provider unavailable" }),
    })
    const harness = makeRunnerHarness({ turns: [replyTurn("t-consumed", "Ignored"), replyTurn("t-retry", "Recovered")] })
    harness.controls.streamStarted = streamStarted
    harness.controls.streamGate = streamGate
    harness.controls.streamFailure = failure

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Retry after failure" }),
          resume: false,
        })

        const first = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => streamStarted.promise)
        const second = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.yieldNow

        expect(harness.requests, "the second waiter joins rather than issuing its own request").toHaveLength(1)

        streamGate.open()
        const [firstExit, secondExit] = yield* Effect.all([Fiber.await(first), Fiber.await(second)])
        expect(secondExit, "both waiters see the same outcome").toEqual(firstExit)

        harness.controls.streamFailure = undefined
        yield* resumeUntil("Recovered")
      }),
      "claim — a failed run fans out and stays retryable",
    )

    expect(harness.requests, "the failure did not poison the session").toHaveLength(2)
  })

  test("runs steering input accepted while the active provider turn fails", async () => {
    const streamStarted = makeLatch()
    const streamGate = makeLatch()
    const failure = new LLMError({
      module: "test",
      method: "stream",
      reason: new TransportReason({ message: "Provider unavailable" }),
    })
    const harness = makeRunnerHarness({ turns: [replyTurn("t-consumed", "Ignored"), replyTurn("t-recover", "Recovered")] })
    harness.controls.streamStarted = streamStarted
    harness.controls.streamGate = streamGate
    harness.controls.streamFailure = failure

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Start working" }),
          resume: false,
        })

        const first = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
        yield* Effect.promise(() => streamStarted.promise)
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Recover with this" }),
          delivery: "steer",
        })

        streamGate.open()
        expect(yield* Fiber.join(first).pipe(Effect.flip)).toBe(failure)

        harness.controls.streamFailure = undefined
        yield* resumeUntil("Recovered")
      }),
      "claim — a steer accepted during a failing turn still runs",
    )

    expect(harness.requests).toHaveLength(2)
    expect(userTexts(harness.requests[1]!)).toEqual(["Start working", "Recover with this"])
  })

  test("🔴 a harness note waiting as a steer is not the operator: it neither cuts a reply nor ends the wait for the voice", async () => {
    const harness = makeRunnerHarness({ turns: [] })
    const seen = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        const { db } = yield* Database.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Start" }), resume: false })
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: applySteerProvenance("No one is going to reply. Continue on your own.") }),
          delivery: "steer",
          resume: false,
        })
        const noteOnly = {
          any: yield* SessionInput.hasPending(db, HARNESS_SESSION, "steer"),
          operator: yield* SessionInput.hasPendingFromOperator(db, HARNESS_SESSION),
        }
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Actually, stop and look at this." }),
          delivery: "steer",
          resume: false,
        })
        return { noteOnly, withOperator: yield* SessionInput.hasPendingFromOperator(db, HARNESS_SESSION) }
      }),
      "claim — only the operator's own steer interrupts",
    )
    expect(seen.noteOnly).toEqual({ any: true, operator: false })
    expect(seen.withOperator).toBe(true)
  })
})
