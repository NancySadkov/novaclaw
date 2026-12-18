import { describe, expect, test } from "bun:test"
import { canContinue, finishedRuns, lossText, runDetailParts } from "./train-runs"

describe("the Genome tab's run history", () => {
  test("lists only finished runs; a queued or running one is shown as the active run, not in history", () => {
    const runs = [
      { id: "a", state: "running" },
      { id: "b", state: "queued" },
      { id: "c", state: "succeeded" },
      { id: "d", state: "failed" },
      { id: "e", state: "cancelled" },
    ]
    expect(finishedRuns(runs).map((run) => run.id)).toEqual(["c", "d", "e"])
    expect(finishedRuns(undefined)).toEqual([])
  })

  test("an example count or adapter is shown only once it is known", () => {
    expect(runDetailParts({})).toEqual({})
    expect(runDetailParts({ adapter: "", examples: undefined })).toEqual({})
    expect(runDetailParts({ adapter: "elara-tr_1", examples: 0 })).toEqual({ adapter: "elara-tr_1", examples: 0 })
  })

  test("a finished run can train more only while its trained adapter is still on the box", () => {
    const trained = { state: "failed", kind: "nightly", adapter: "elara-1", loss: 0.22 }
    expect(canContinue(trained)).toBe(true)
    expect(canContinue({ ...trained, kind: "continue" })).toBe(true)
    expect(canContinue({ ...trained, loss: undefined })).toBe(false)
    expect(canContinue({ ...trained, adapterRemoved: true })).toBe(false)
    expect(canContinue({ ...trained, state: "running" })).toBe(false)
    expect(canContinue({ ...trained, kind: "restore" })).toBe(false)
  })

  test("a loss shows three decimals below one and two above", () => {
    expect(lossText(undefined)).toBeUndefined()
    expect(lossText(0.2240)).toBe("0.224")
    expect(lossText(2.99121)).toBe("2.99")
  })
})
