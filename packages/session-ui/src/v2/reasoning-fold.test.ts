import { describe, expect, test } from "bun:test"
import { reasoningGoesInReceipt, reasoningOpenDefault, toolOpenDefault } from "./reasoning-fold"

describe("reasoningOpenDefault", () => {
  test("collapsed (Normal) stays folded regardless of streaming state", () => {
    expect(reasoningOpenDefault("collapsed", false)).toBe(false)
    expect(reasoningOpenDefault("collapsed", true)).toBe(false)
  })

  test("open (Developer) stays expanded regardless of streaming state", () => {
    expect(reasoningOpenDefault("open", false)).toBe(true)
    expect(reasoningOpenDefault("open", true)).toBe(true)
  })

  test("live (Advanced) is open while streaming, collapsed once the turn is done", () => {
    expect(reasoningOpenDefault("live", false, true)).toBe(true)
    expect(reasoningOpenDefault("live", true, true)).toBe(false)
  })

  test("🔴 live does NOT collapse a completed part while the turn is still running", () => {
    expect(reasoningOpenDefault("live", true, false)).toBe(true)
    expect(reasoningOpenDefault("live", false, false)).toBe(true)
  })

  test("NEGATIVE CONTROL: `settled` does not just pin everything open", () => {
    expect(reasoningOpenDefault("live", true, true)).toBe(false)
  })

  test("a running turn changes nothing for the other two modes", () => {
    expect(reasoningOpenDefault("collapsed", true, false)).toBe(false)
    expect(reasoningOpenDefault("collapsed", false, false)).toBe(false)
    expect(reasoningOpenDefault("open", true, false)).toBe(true)
    expect(reasoningOpenDefault("open", false, false)).toBe(true)
  })

  test("callers that render history and pass no `settled` fold exactly as before", () => {
    expect(reasoningOpenDefault("live", true)).toBe(false)
    expect(reasoningOpenDefault("live", false)).toBe(true)
  })
})

describe("toolOpenDefault", () => {
  test("only Developer (open) expands tool cards by default", () => {
    expect(toolOpenDefault("open")).toBe(true)
    expect(toolOpenDefault("collapsed")).toBe(false)
    expect(toolOpenDefault("live")).toBe(false)
  })
})

describe("reasoning goes inside the Details receipt", () => {
  test("a normal settled message folds it in", () => {
    expect(reasoningGoesInReceipt({ hasTiming: true })).toBe(true)
    expect(reasoningGoesInReceipt({ half: "work", hasTiming: true })).toBe(true)
  })

  test("NO TIMING means no fold exists — the reasoning stays where it is", () => {
    expect(reasoningGoesInReceipt({ hasTiming: false })).toBe(false)
    expect(reasoningGoesInReceipt({ half: "work", hasTiming: false })).toBe(false)
  })

  test("the ANSWER half renders no receipt, so it keeps its own reasoning", () => {
    expect(reasoningGoesInReceipt({ half: "answer", hasTiming: true })).toBe(false)
    expect(reasoningGoesInReceipt({ half: "answer", hasTiming: false })).toBe(false)
  })
})
