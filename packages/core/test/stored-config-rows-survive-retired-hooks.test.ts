import { describe, expect, test } from "bun:test"
import { Effect, Exit, Schema } from "effect"
import { ConfigAgent } from "../src/config/agent"
import { ConfigNudge } from "../src/config/nudge"
import { Nudge } from "../src/nudge"

const decodes = (layer: unknown) =>
  Exit.isSuccess(Effect.runSync(Effect.exit(Schema.decodeUnknownEffect(ConfigAgent.Info)(layer))))

const stored = (hook: unknown, overrides: Record<string, unknown> = {}) => ({
  id: "nud_retired",
  name: "Judge me",
  hook,
  text: "Look at what you have done so far.",
  ...overrides,
})

describe("a stored nudge whose hook was retired still loads", () => {
  test("the retired introspection hook decodes, so the officer's whole row is not dropped", () => {
    expect(decodes({ nudges: [stored({ type: "introspection" })] })).toBe(true)
    expect(decodes({ model: "spark/qwen3.8-27b", nudges: [stored({ type: "introspection" })] })).toBe(true)
  })

  test("…and it is INERT: no event can fire it", () => {
    const nudge = ConfigNudge.Info.make(structuredClone(stored({ type: "introspection" })) as never)
    const events = [
      { type: "clock", id: "c" },
      { type: "tool", id: "t", name: "bash", input: { command: "ls" } },
      { type: "session-restarted", id: "r" },
      { type: "empty-turn", id: "e" },
      { type: "prompt", id: "p" },
    ] as const
    for (const event of events) expect(Nudge.matches(nudge, event as never)).toBe(false)
  })

  test("the retired finish-audit hook decodes and never fires, so the officer's row is not dropped", () => {
    expect(decodes({ nudges: [stored({ type: "finish-audit" })] })).toBe(true)
    const nudge = ConfigNudge.Info.make(structuredClone(stored({ type: "finish-audit" })) as never)
    for (const event of [{ type: "clock", id: "c" }, { type: "stuck", id: "s" }, { type: "empty-turn", id: "e" }])
      expect(Nudge.matches(nudge, event as never)).toBe(false)
  })

  test("a genuinely malformed hook is STILL refused — a tombstone, not blanket tolerance", () => {
    expect(decodes({ nudges: [stored({ type: "not-a-hook" })] })).toBe(false)
    expect(decodes({ nudges: [stored({ type: "text-match" })] })).toBe(false)
    expect(decodes({ nudges: [stored({ type: "text-match", pattern: "done" })] })).toBe(true)
  })
})
