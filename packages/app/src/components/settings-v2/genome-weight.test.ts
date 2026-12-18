import { describe, expect, test } from "bun:test"
import { numberEntry, weightEntry, weightPlan, weightTotal } from "./genome-weight"

const linkerCount = (count: number, weight: number) => {
  if (count === 0) return 0
  const whole = Math.floor(weight)
  const extra = Math.round((weight - whole) * count)
  return Math.max(whole * count + extra, 1)
}

describe("weightPlan", () => {
  test("counts match the linker for every weight step and section size", () => {
    for (const count of [0, 1, 2, 3, 7, 10, 100, 333])
      for (let step = 10; step <= 1000; step += 5) {
        const weight = step / 100
        expect(weightTotal(count, weight)).toBe(linkerCount(count, weight))
      }
  })

  test("1 trains every conversation once", () => {
    expect(weightPlan(100, 1)).toEqual({ kind: "whole", count: 100, times: 1, total: 100 })
  })

  test("0.5 trains a fixed half and names the half left out", () => {
    expect(weightPlan(100, 0.5)).toEqual({ kind: "part", count: 100, picked: 50, left: 50 })
  })

  test("2.5 trains all twice plus a picked half once more", () => {
    expect(weightPlan(100, 2.5)).toEqual({ kind: "mixed", count: 100, times: 2, picked: 50, total: 250 })
  })

  test("a weight too small to pick anything still keeps one", () => {
    expect(weightPlan(4, 0.1)).toEqual({ kind: "part", count: 4, picked: 1, left: 3 })
  })

  test("a single conversation and an empty section", () => {
    expect(weightPlan(1, 0.3)).toEqual({ kind: "single", total: 1 })
    expect(weightPlan(1, 3)).toEqual({ kind: "single", total: 3 })
    expect(weightPlan(0, 2)).toEqual({ kind: "empty" })
  })
})

describe("weightEntry", () => {
  test("a value in range is kept, rounded to hundredths", () => {
    expect(weightEntry("2.5", 1)).toEqual({ ok: true, value: 2.5 })
    expect(weightEntry("0,75", 1)).toEqual({ ok: true, value: 0.75 })
  })

  test("a value out of range is clamped and reported", () => {
    expect(weightEntry("20", 1)).toEqual({ ok: false, reason: "outside", typed: "20", value: 10 })
    expect(weightEntry("0", 1)).toEqual({ ok: false, reason: "outside", typed: "0", value: 0.1 })
  })

  test("text that is not a number keeps the current weight", () => {
    expect(weightEntry("lots", 3)).toEqual({ ok: false, reason: "notNumber", typed: "lots", value: 3 })
    expect(weightEntry("", 3)).toEqual({ ok: false, reason: "notNumber", typed: "", value: 3 })
  })
})

describe("numberEntry", () => {
  test("a seed is a whole number and a typo keeps the seed it had", () => {
    expect(numberEntry("42", 7, -2_147_483_648, 2_147_483_647, 0)).toEqual({ ok: true, value: 42 })
    expect(numberEntry("4x", 7, -2_147_483_648, 2_147_483_647, 0)).toEqual({ ok: false, reason: "notNumber", typed: "4x", value: 7 })
  })

  test("a splice share past 100 percent is clamped and reported", () => {
    expect(numberEntry("150", 20, 0, 100, 0)).toEqual({ ok: false, reason: "outside", typed: "150", value: 100 })
  })
})
