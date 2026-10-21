import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { EventV2 } from "@novaclaw/core/event"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import {
  HARNESS_SESSION,
  completeTurn,
  drive,
  exitTurn,
  makeLatch,
  makeRunnerHarness,
  resumeUntil,
  type RunnerHarness,
} from "./fixture/runner-harness"


describe("the harness drives the real drain", () => {
  test("🔴 S2 admission — one scripted turn writes one assistant message", async () => {
    const harness = makeRunnerHarness({
      withExitTool: true,
      turns: [completeTurn("text-1", "Hello from the drain."), exitTurn("done")],
      utilityTurns: [completeTurn("audit", "YES")],
    })

    const context = await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Say hello" }),
          resume: false,
        })
        yield* session.resume(HARNESS_SESSION)
        return yield* session.context(HARNESS_SESSION)
      }),
      "S2 admission — scripted turn",
    )

    expect(context.slice(0, 2)).toMatchObject([
      { type: "user", text: "Say hello" },
      { type: "assistant", finish: "stop", content: [{ type: "text", id: "text-1", text: "Hello from the drain." }] },
    ])
    expect(harness.requests, "only the answer and the officer's exit are interactive").toHaveLength(2)
    expect(harness.utilityRequests, "the exit acceptance verifier is classified, not interactive").toHaveLength(1)
  })

  test("🔴 the session reaches its terminal status BEFORE post-drain maintenance, not after it", async () => {
    const harness = makeRunnerHarness({
      withExitTool: true,
      turns: [completeTurn("text-1", "Answer."), exitTurn("done")],
      utilityTurns: [completeTurn("audit", "YES")],
    })
    const timeline: string[] = []

    await drive(
      harness,
      Effect.gen(function* () {
        const events = yield* EventV2.Service
        yield* events.listen((event) =>
          Effect.sync(() => {
            if (!event.type.startsWith("session.status")) return
            const status = (event.data as { status?: { type?: string } } | undefined)?.status
            if (status?.type) timeline.push(`${status.type}@${harness.maintenanceRequests.length}`)
          }),
        )
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Say hello" }),
          resume: false,
        })
        yield* session.resume(HARNESS_SESSION)
      }),
      "idle before post-drain maintenance",
    )

    expect(timeline.join(" → ")).toContain("exited@0")
    expect(timeline.filter((entry) => entry.startsWith("busy@1")).join(" → ")).toBe("")
  })

  test("two harnesses in one file do not share a drain", async () => {
    const first = makeRunnerHarness({ turns: [completeTurn("text-a", "First.")] })
    const second = makeRunnerHarness({ turns: [completeTurn("text-b", "Second.")] })

    const run = (harness: RunnerHarness, text: string, label: string) =>
      drive(
        harness,
        Effect.gen(function* () {
          const session = yield* SessionV2.Service
          yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text }), resume: false })
          yield* resumeUntil(text === "Ask first" ? "First." : "Second.")
          return yield* session.context(HARNESS_SESSION)
        }),
        label,
      )

    const a = await run(first, "Ask first", "isolation — first")
    const b = await run(second, "Ask second", "isolation — second")

    expect(a).toMatchObject([{ type: "user", text: "Ask first" }, { content: [{ text: "First." }] }])
    expect(b).toMatchObject([{ type: "user", text: "Ask second" }, { content: [{ text: "Second." }] }])
    expect(first.requests).toHaveLength(1)
    expect(second.requests).toHaveLength(1)
  })
})

describe("hidden startup work is interruptible", () => {
  test("an interrupt DURING system-context load stops the turn before the provider is called", async () => {
    const reached = makeLatch()
    const release = makeLatch()
    const harness = makeRunnerHarness({ turns: [completeTurn("text-1", "should never be produced")] })
    harness.controls.systemLoadHook = Effect.promise(async () => {
      reached.open()
      await release.promise
    })

    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Say hello" }),
          resume: false,
        })
        yield* Effect.race(
          session.resume(HARNESS_SESSION),
          Effect.promise(() => reached.promise),
        )
        release.open()
      }),
      "startup interruptibility",
    )

    expect(harness.requests, "interrupting during startup must not reach the provider").toHaveLength(0)
  })
})
