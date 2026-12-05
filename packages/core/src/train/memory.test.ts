import { describe, expect, test } from "bun:test"
import { TrainMemory } from "./memory"
import * as DatasetCheck from "./dataset-check"

const conversation = (chars: number) => ({
  messages: [
    { role: "user" as const, content: "x" },
    { role: "assistant" as const, content: "y".repeat(chars) },
  ],
})

describe("training memory is measured per box, and a dataset that does not fit says so before Train", () => {
  test("no GPU_GB means no budget; the formula's coefficients default to the measured ones", () => {
    expect(TrainMemory.budgetOf({})).toBeUndefined()
    expect(TrainMemory.budgetOf({ GPU_GB: "56", MAX_TOKENS: "8192" })).toEqual({ gpuGb: 56, baseGb: 18.5, gbPer1k: 1.2, maxTokens: 8192 })
    expect(TrainMemory.budgetOf({ GPU_GB: "40", TRAIN_BASE_GB: "10", TRAIN_GB_PER_1K: "2" })).toEqual({
      gpuGb: 40,
      baseGb: 10,
      gbPer1k: 2,
      maxTokens: Number.POSITIVE_INFINITY,
    })
  })

  test("the measured run fits its own numbers: 4050 tokens took 23.3 GB on the Spark", () => {
    const budget = TrainMemory.budgetOf({ GPU_GB: "56" })!
    expect(TrainMemory.needGb(4050, budget)).toBeCloseTo(23.36, 1)
  })

  test("the length that fits is the cap's share after the base, never above MAX_TOKENS", () => {
    expect(TrainMemory.fitTokens(TrainMemory.budgetOf({ GPU_GB: "24", MAX_TOKENS: "8192" })!)).toBe(4583)
    expect(TrainMemory.fitTokens(TrainMemory.budgetOf({ GPU_GB: "56", MAX_TOKENS: "8192" })!)).toBe(8192)
    expect(TrainMemory.fitTokens(TrainMemory.budgetOf({ GPU_GB: "12" })!)).toBe(0)
  })

  test("🔴 a dataset longer than the budget warns, naming how many are shortened and to what", () => {
    const budget = TrainMemory.budgetOf({ GPU_GB: "24", MAX_TOKENS: "8192" })!
    const check = DatasetCheck.checked([conversation(100), conversation(30_000), conversation(40_000)], 2, budget)
    expect(check.memory?.over).toBe(2)
    expect(check.memory?.fitTokens).toBe(4583)
    expect(check.warnings[0]?.level).toBe("strong")
    expect(check.warnings[0]?.text).toContain("2 conversations are longer than about 4583 tokens")
    expect(check.warnings[0]?.text).toContain("Raise GPU_GB")
  })

  test("NEGATIVE CONTROL: a dataset that fits carries the numbers but no memory warning", () => {
    const budget = TrainMemory.budgetOf({ GPU_GB: "56", MAX_TOKENS: "8192" })!
    const check = DatasetCheck.checked([conversation(100), conversation(2_000)], 2, budget)
    expect(check.memory?.over).toBe(0)
    expect(check.warnings.some((warning) => warning.text.includes("GPU_GB"))).toBe(false)
  })
})
