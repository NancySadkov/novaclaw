import { describe, expect, test } from "bun:test"
import { elapsedMs, phaseLabel } from "./turn-receipt"

describe("elapsed is measured from the run, not the turn", () => {
  const runStartedAt = 1_000
  const secondTurnStartedAt = 9_000
  const now = 12_000

  test("🔴 a turn-scoped anchor RESETS — this is the defect, stated as a number", () => {
    expect(elapsedMs(secondTurnStartedAt, undefined, now)).toBe(3_000)
  })

  test("🔴 a run-scoped anchor keeps counting across the turn boundary", () => {
    expect(elapsedMs(runStartedAt, undefined, now)).toBe(11_000)
  })

  test("CONTROL — a SETTLED turn still reports its own duration, not the run's", () => {
    expect(elapsedMs(secondTurnStartedAt, 10_500, now)).toBe(1_500)
  })

  test("CONTROL — a completed run is measured to its completion, not to now", () => {
    expect(elapsedMs(runStartedAt, 11_000, now)).toBe(10_000)
  })
})

describe("phase labels name stages, and stages go inside the fold", () => {
  test("the label that was being used as a title is a STAGE name", () => {
    expect(phaseLabel("generation")).toBe("Writing the answer")
    expect(phaseLabel("provider-prefill")).toBe("Waiting for the model")
  })
})
