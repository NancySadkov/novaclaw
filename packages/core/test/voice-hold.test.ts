import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { VoiceHold } from "../src/session/voice-hold"

const fakeDb = (rows: Map<string, number>, broken = false) =>
  ({
    select: () => ({
      from: () => ({
        where: () => ({
          get: () => (broken ? Effect.fail(new Error("no such table")) : Effect.succeed(rows.has("s") ? { until: rows.get("s") } : undefined)),
        }),
      }),
    }),
  }) as never

describe("an agent waits for its voice", () => {
  test("🔴 it waits while the window holds it, and goes on once the hold lapses", async () => {
    const rows = new Map([["s", Date.now() + 600]])
    const waited = await Effect.runPromise(VoiceHold.waitForVoice(fakeDb(rows), "s", Effect.succeed(false)))
    expect(waited).toBeGreaterThanOrEqual(500)
    expect(waited).toBeLessThan(2_000)
  })

  test("🔴 a message from the user ends the wait at once", async () => {
    const rows = new Map([["s", Date.now() + 60_000]])
    const waited = await Effect.runPromise(VoiceHold.waitForVoice(fakeDb(rows), "s", Effect.succeed(true)))
    expect(waited).toBeLessThan(200)
  })

  test("no hold, or a broken store, never holds the agent", async () => {
    expect(await Effect.runPromise(VoiceHold.waitForVoice(fakeDb(new Map()), "s", Effect.succeed(false)))).toBeLessThan(100)
    const rows = new Map([["s", Date.now() + 60_000]])
    expect(await Effect.runPromise(VoiceHold.waitForVoice(fakeDb(rows, true), "s", Effect.succeed(false)))).toBeLessThan(100)
  })
})
