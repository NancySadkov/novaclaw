import { expect, test } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect, Fiber } from "effect"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionTable } from "@novaclaw/core/session/sql"
import { completeTurn, drive, HARNESS_SESSION, makeLatch, makeRunnerHarness } from "./fixture/runner-harness"

const asManager = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* db
    .update(SessionTable)
    .set({ agent: "lamprias" })
    .where(eq(SessionTable.id, HARNESS_SESSION))
    .run()
    .pipe(Effect.orDie)
  const agents = yield* AgentConfigStore.Service
  yield* agents.setLayers("lamprias", [new ConfigAgent.Info({ name: "Lamprias", kind: "agent", mode: "primary" })])
  return agents
})

const pauseNova = (agents: AgentConfigStore.Interface) =>
  Effect.gen(function* () {
    const layers = (yield* agents.agents()).nova ?? []
    yield* agents.setLayers("nova", [...layers, new ConfigAgent.Info({ disabled: true })])
  })

test("an officer paused through its superior stops at the next step and takes no more turns", async () => {
  const started = makeLatch()
  const gate = makeLatch()
  const harness = makeRunnerHarness({
    turns: [completeTurn("first", "First step settled"), completeTurn("second", "Should not run")],
  })
  harness.controls.streamStarted = started
  harness.controls.streamGate = gate
  await drive(
    harness,
    Effect.gen(function* () {
      const agents = yield* asManager
      const session = yield* SessionV2.Service
      yield* session.prompt({
        sessionID: HARNESS_SESSION,
        prompt: Prompt.make({ text: "Assign the next unit" }),
        resume: false,
      })
      const running = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
      yield* Effect.promise(() => started.promise)
      yield* pauseNova(agents)
      expect((yield* AgentConfigStore.paused(agents)).has("lamprias")).toBe(true)
      yield* session.prompt({
        sessionID: HARNESS_SESSION,
        prompt: Prompt.make({ text: "And report back" }),
        delivery: "steer",
        resume: false,
      })
      gate.open()
      yield* Fiber.join(running)
      expect(harness.requests).toHaveLength(1)
      yield* session.resume(HARNESS_SESSION)
      expect(harness.requests).toHaveLength(1)
    }),
    "a superior's pause reaches a running subordinate",
  )
}, 70_000)

test("an officer resumed by name runs under a paused superior", async () => {
  const started = makeLatch()
  const gate = makeLatch()
  const harness = makeRunnerHarness({ turns: [completeTurn("first", "Working")] })
  harness.controls.streamStarted = started
  harness.controls.streamGate = gate
  await drive(
    harness,
    Effect.gen(function* () {
      const agents = yield* asManager
      yield* pauseNova(agents)
      yield* agents.setLayers("lamprias", [
        new ConfigAgent.Info({ name: "Lamprias", kind: "agent", mode: "primary", disabled: false }),
      ])
      expect((yield* AgentConfigStore.paused(agents)).has("lamprias")).toBe(false)
      const session = yield* SessionV2.Service
      yield* session.prompt({
        sessionID: HARNESS_SESSION,
        prompt: Prompt.make({ text: "Assign the next unit" }),
        resume: false,
      })
      const running = yield* session.resume(HARNESS_SESSION).pipe(Effect.forkChild)
      yield* Effect.promise(() => started.promise)
      expect(harness.requests).toHaveLength(1)
      yield* agents.setLayers("lamprias", [
        new ConfigAgent.Info({ name: "Lamprias", kind: "agent", mode: "primary", disabled: true }),
      ])
      gate.open()
      yield* Fiber.join(running)
      expect(harness.requests).toHaveLength(1)
    }),
    "a resume by name outranks the superior",
  )
}, 70_000)
