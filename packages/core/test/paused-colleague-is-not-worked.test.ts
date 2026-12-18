import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"
import { ColleagueHandoff } from "@novaclaw/core/session/colleague-handoff"
import { ColleagueTool } from "@novaclaw/core/tool/colleague"


describe("the model-facing roster", () => {
  test("🔴 MARKS a paused colleague rather than hiding one", () => {
    const roster = ColleagueTool.formatRoster(
      [
        { id: "wren", name: "Wren", title: "Writer" },
        { id: "edda", name: "Edda", title: "Editor", paused: true },
      ],
      "nova",
    )
    expect(roster).toContain("PAUSED")
    expect(roster).toContain("Edda")
    expect(roster).toContain("Wren")
  })

  test("an active colleague carries no marking", () => {
    expect(ColleagueTool.formatRoster([{ id: "wren", name: "Wren" }], "nova")).not.toContain("PAUSED")
  })
})

const noChatOpener = () => Effect.die("this graph cannot open a colleague chat")

describe("delivery", () => {
  const parts = (paused: boolean) =>
    ColleagueHandoff.fromParts({
      db: undefined as never,
      events: undefined as never,
      session: () => Effect.succeed({ agent: "nova" }),
      wake: () => Effect.succeed(true),
      store: undefined as never,
      chat: noChatOpener,
      roster: Effect.succeed([{ id: "nova" }, { id: "edda", paused: true }] as never),
      refresh: Effect.void,
      takenNames: Effect.succeed([]),
      forget: () => Effect.void,
      paused: () => Effect.succeed(paused),
    })

  test("🔴 a paused colleague is REFUSED with a reason, before any chat is opened or written", async () => {
    const outcome = await Effect.runPromise(
      parts(true).deliver({ from: "ses_nova" as never, colleague: "edda", message: "the ledger?" }),
    )
    expect(outcome.delivered).toBe(false)
    expect(outcome.refused).toContain("paused")
    expect(outcome.paused).toEqual(["edda"])
  })

  test("⚠️ an UNKNOWN paused-state does not refuse — a hand-off is not blocked on a maybe", async () => {
    const withoutPredicate = ColleagueHandoff.fromParts({
      db: undefined as never,
      events: undefined as never,
      session: () => Effect.succeed({ agent: "nova" }),
      wake: () => Effect.succeed(true),
      store: undefined as never,
      chat: noChatOpener,
      roster: Effect.succeed([{ id: "nova" }, { id: "edda" }] as never),
      refresh: Effect.void,
      takenNames: Effect.succeed([]),
      forget: () => Effect.void,
    })
    const exit = await Effect.runPromise(
      Effect.exit(withoutPredicate.deliver({ from: "ses_nova" as never, colleague: "edda", message: "hi" })),
    )
    expect(exit._tag).toBe("Failure")
  })
})

test("the runner refuses a paused officer's turn at entry and at every step, from the stored pause", () => {
  const source = fs.readFileSync(path.resolve(import.meta.dir, "../src/session/runner/llm.ts"), "utf8")
  expect(source).toMatch(/AgentConfigStore\.paused\(agentConfigs\)/)
  expect(source).toMatch(/const run = Effect\.fn\("SessionRunner\.run"\)[\s\S]{0,200}if \(yield\* officerPaused\(input\.sessionID\)\) return/)
  expect(source).toMatch(/const heldOrPaused = [\s\S]{0,200}WorkProjects\.held\(db, sessionID\)\) \|\| \(yield\* officerPaused\(sessionID\)\)/)
  expect(source).toMatch(/settlePassiveInputs\([^\n]*\n\s*if \(yield\* heldOrPaused\(input\.sessionID\)\) return/)
  expect(source).toMatch(/completedTurn = true\s*if \(yield\* heldOrPaused\(input\.sessionID\)\) return/)
  expect(source).toMatch(/if \(yield\* heldOrPaused\(input\.sessionID\)\) return "stopped" as const/)
})
