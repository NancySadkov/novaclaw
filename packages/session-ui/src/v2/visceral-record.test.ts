import { describe, expect, test } from "bun:test"
import { visceralRecord } from "./visceral-record"

describe("a call record in the work log", () => {
  test("a touch shows what it was and how, a custom one by its words", () => {
    expect(visceralRecord("~touch sensually lick_vaginal_lips~ Completed.")).toEqual({
      name: "touch",
      detail: "Lick vaginal lips · sensually",
      outcome: "Completed.",
    })
    expect(visceralRecord("~touch gently hold_hand~ Success.")).toEqual({ name: "touch", detail: "🤝 Hold hand · gently", outcome: "Success." })
  })

  test("any other call shows its arguments and its outcome", () => {
    expect(visceralRecord("~calc 2*3~ Calculated 6.")).toEqual({ name: "calc", detail: "2*3", outcome: "Calculated 6." })
    expect(visceralRecord("~calc(2*3)~ Calculated 6.")).toEqual({ name: "calc", detail: "2*3", outcome: "Calculated 6." })
    expect(visceralRecord("~time~ It is noon.")).toEqual({ name: "time", detail: "", outcome: "It is noon." })
    expect(visceralRecord("no call here")).toBeUndefined()
  })
})
