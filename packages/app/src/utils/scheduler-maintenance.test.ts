import { describe, expect, test } from "bun:test"
import { openMaintenance } from "./scheduler-maintenance"

describe("scheduler maintenance chip", () => {
  test("every in-turn model check is named on the officer's row while it runs", () => {
    for (const [phase, label] of [
      ["compaction", "compacting"],
      ["exit-review", "reviewing exit"],
      ["nudge-judge", "judging nudge"],
      ["tool-summary", "summarizing output"],
    ] as const) {
      const shown = openMaintenance([
        { phase: "generation", startedAt: 1, completedAt: 5 },
        { phase, startedAt: 7 },
      ])
      expect(shown).toMatchObject({ phase, label, startedAt: 7 })
    }
  })

  test("a finished check and an ordinary generation show nothing", () => {
    expect(openMaintenance([{ phase: "exit-review", startedAt: 1, completedAt: 3 }])).toBeUndefined()
    expect(openMaintenance([{ phase: "generation", startedAt: 1 }])).toBeUndefined()
    expect(openMaintenance(undefined)).toBeUndefined()
  })

  test("the newest open check wins when one runs inside another", () => {
    expect(
      openMaintenance([
        { phase: "compaction", startedAt: 1 },
        { phase: "tool-summary", startedAt: 4 },
      ])?.phase,
    ).toBe("tool-summary")
  })
})
