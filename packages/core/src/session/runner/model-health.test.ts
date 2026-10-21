import { describe, expect, test, beforeEach } from "bun:test"
import { ModelHealth } from "./model-health"


const spark = { providerID: "spark-holo", id: "holo3.1" }
const other = { providerID: "anthropic", id: "claude-opus-5" }

beforeEach(() => ModelHealth.reset())

describe("ModelHealth", () => {
  test("one failure is a BLIP, not a verdict", () => {
    ModelHealth.failed(spark, 1_000)
    expect(ModelHealth.sick(spark, 1_000)).toBe(false)
  })

  test("two failures inside the window is a sick endpoint", () => {
    ModelHealth.failed(spark, 1_000)
    ModelHealth.failed(spark, 2_000)
    expect(ModelHealth.sick(spark, 2_000)).toBe(true)
  })

  test("failures AGE OUT — two failures an hour apart is a model that works", () => {
    ModelHealth.failed(spark, 0)
    ModelHealth.failed(spark, 60 * 60_000)
    expect(ModelHealth.sick(spark, 60 * 60_000)).toBe(false)
  })

  test("a sick model recovers the moment one turn succeeds", () => {
    ModelHealth.failed(spark, 1_000)
    ModelHealth.failed(spark, 2_000)
    expect(ModelHealth.sick(spark, 2_000)).toBe(true)
    ModelHealth.succeeded(spark)
    expect(ModelHealth.sick(spark, 2_000)).toBe(false)
  })

  test("health is PER ENDPOINT — a dead local server does not demote the cloud", () => {
    ModelHealth.failed(spark, 1_000)
    ModelHealth.failed(spark, 2_000)
    expect(ModelHealth.sick(other, 2_000)).toBe(false)
  })

  test("the same model id on two providers is two endpoints", () => {
    const a = { providerID: "spark-holo", id: "shared" }
    const b = { providerID: "openrouter", id: "shared" }
    ModelHealth.failed(a, 1_000)
    ModelHealth.failed(a, 2_000)
    expect(ModelHealth.sick(a, 2_000)).toBe(true)
    expect(ModelHealth.sick(b, 2_000)).toBe(false)
  })

  test("success on the substitute does not clear the sick model's record", () => {
    ModelHealth.failed(spark, 1_000)
    ModelHealth.failed(spark, 2_000)
    ModelHealth.succeeded(other)
    expect(ModelHealth.sick(spark, 3_000)).toBe(true)
  })

  test("the failure list is TRIMMED, not grown forever", () => {
    for (let n = 0; n < 50; n++) ModelHealth.failed(spark, n * 60_000)
    expect(ModelHealth.failures(spark, 49 * 60_000)).toBeLessThanOrEqual(ModelHealth.WINDOW_MS / 60_000 + 1)
  })

  test("isSick is pure — the same inputs answer the same way with no store involved", () => {
    expect(ModelHealth.isSick([1_000, 2_000], 2_000)).toBe(true)
    expect(ModelHealth.isSick([1_000], 2_000)).toBe(false)
    expect(ModelHealth.isSick([], 2_000)).toBe(false)
  })
})
