import { describe, expect, test } from "bun:test"
import { ModelV2 } from "@novaclaw/core/model"
import { SessionRunnerModel } from "@novaclaw/core/session/runner/model"


const resolve = SessionRunnerModel.resolveImageLimit

describe("the floor — assume ONE image unless something knows better", () => {
  test("nothing known at all resolves to 1, never to unlimited", () => {
    expect(resolve({})).toBe(1)
    expect(resolve({ declared: undefined, discovered: undefined, persisted: undefined })).toBe(1)
  })

  test("the constant is 1, and it is the same one the resolver uses", () => {
    expect(ModelV2.DEFAULT_IMAGE_LIMIT).toBe(1)
    expect(resolve({})).toBe(ModelV2.DEFAULT_IMAGE_LIMIT)
  })
})

describe("precedence — each source outranks the ones that know less", () => {
  test("a declared catalog limit wins over every measurement", () => {
    expect(resolve({ declared: 8, discovered: 3, persisted: 2 })).toBe(8)
    expect(resolve({ declared: 8 })).toBe(8)
  })

  test("this run's measurement outranks a previous run's", () => {
    expect(resolve({ discovered: 3, persisted: 12 })).toBe(3)
  })

  test("a persisted value is used when nothing newer exists", () => {
    expect(resolve({ persisted: 3 })).toBe(3)
  })

  test("the floor never overrides a real source, so the harness can still learn UP", () => {
    expect(resolve({ declared: 32 })).toBe(32)
    expect(resolve({ discovered: 32 })).toBe(32)
    expect(resolve({ persisted: 32 })).toBe(32)
  })
})

describe("the values a real endpoint actually produces", () => {
  test("holo3.1's measured cap of 3 survives the chain intact", () => {
    expect(resolve({ discovered: 3 })).toBe(3)
  })

  test("a server that refuses even two resolves to 1 and still works", () => {
    expect(resolve({ declared: 1 })).toBe(1)
  })
})
