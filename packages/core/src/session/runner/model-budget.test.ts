import { describe, expect, test } from "bun:test"
import { configuredReasoningContent, configuredToolChannel, defaultThinkingBudget } from "./model"


const CONTEXT = 128_000
const OUTPUT = 32_000

describe("defaultThinkingBudget", () => {
  test("unset: a quarter of the context, capped by the output limit", () => {
    expect(defaultThinkingBudget(undefined, CONTEXT, OUTPUT)).toBe(32_000)
    expect(defaultThinkingBudget(undefined, 40_000, OUTPUT)).toBe(10_000)
    expect(defaultThinkingBudget(undefined, CONTEXT, 0)).toBe(32_000)
    expect(defaultThinkingBudget(undefined, 0, OUTPUT)).toBeUndefined()
  })

  test("configured: honoured as given when reachable — including ABOVE the default", () => {
    expect(defaultThinkingBudget(6_000, CONTEXT, OUTPUT)).toBe(6_000)
    expect(defaultThinkingBudget(31_000, CONTEXT, OUTPUT)).toBe(31_000)
  })

  test("configured: clamped to what the model can actually emit", () => {
    expect(defaultThinkingBudget(600_060_006_000, CONTEXT, OUTPUT)).toBe(OUTPUT)
    expect(defaultThinkingBudget(999_999, CONTEXT, OUTPUT)).toBe(OUTPUT)
    expect(defaultThinkingBudget(999_999, CONTEXT, 0)).toBe(CONTEXT)
  })

  test("configured: degenerate values never produce a negative or fractional ceiling", () => {
    expect(defaultThinkingBudget(-5, CONTEXT, OUTPUT)).toBe(0)
    expect(defaultThinkingBudget(0, CONTEXT, OUTPUT)).toBe(0)
    expect(defaultThinkingBudget(1234.7, CONTEXT, OUTPUT)).toBe(1234)
  })

  test("-1 is the DISABLED sentinel the model dialog writes, and it means off", () => {
    expect(defaultThinkingBudget(-1, CONTEXT, OUTPUT)).toBe(0)
    expect(defaultThinkingBudget(-1, 0, 0)).toBe(0)
  })
})


describe("configuredToolChannel", () => {
  test("the two known values are honoured", () => {
    expect(configuredToolChannel({ toolChannel: "prompted" })).toBe("prompted")
    expect(configuredToolChannel({ toolChannel: "native" })).toBe("native")
  })

  test("🔴 anything else is IGNORED, so a typo leaves the model on its working default", () => {
    for (const value of ["Prompted", "text", "", 1, true, null, undefined])
      expect(configuredToolChannel({ toolChannel: value })).toBeUndefined()
    expect(configuredToolChannel({})).toBeUndefined()
  })
})

describe("configuredReasoningContent", () => {
  test("the two known values are honoured", () => {
    expect(configuredReasoningContent({ reasoningContent: "required" })).toBe("required")
    expect(configuredReasoningContent({ reasoningContent: "optional" })).toBe("optional")
  })

  test("anything else is ignored", () => {
    for (const value of ["Required", "", 1, true, null, undefined])
      expect(configuredReasoningContent({ reasoningContent: value })).toBeUndefined()
  })
})
