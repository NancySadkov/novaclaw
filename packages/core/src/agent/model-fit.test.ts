import { describe, expect, test } from "bun:test"
import { AgentModelFit } from "./model-fit"
import { ModelTaxonomy } from "../model-taxonomy"


describe("the class comparison", () => {
  test("a model beneath the declared class is below it", () => {
    expect(AgentModelFit.below({ needs: "smart", bound: "fast" })).toBe(true)
    expect(AgentModelFit.below({ needs: "smart", bound: "usual" })).toBe(true)
    expect(AgentModelFit.below({ needs: "usual", bound: "fast" })).toBe(true)
  })

  test("meeting the class exactly is NOT below it", () => {
    expect(AgentModelFit.below({ needs: "usual", bound: "usual" })).toBe(false)
    expect(AgentModelFit.below({ needs: "fast", bound: "fast" })).toBe(false)
  })

  test("a stronger model is never a complaint", () => {
    expect(AgentModelFit.below({ needs: "fast", bound: "smart" })).toBe(false)
    expect(AgentModelFit.below({ needs: "usual", bound: "smart" })).toBe(false)
  })

  test("an unrated model is compared as Usual, never as Fast", () => {
    const unrated = ModelTaxonomy.of({ taxonomy: undefined })
    expect(unrated).toBe("usual")
    expect(AgentModelFit.below({ needs: "usual", bound: unrated })).toBe(false)
    expect(AgentModelFit.below({ needs: "smart", bound: unrated })).toBe(true)
  })

  test("an UNRANKED model is beneath EVERY requirement", () => {
    for (const needs of ["smart", "usual", "fast"] as const)
      expect(AgentModelFit.below({ needs, bound: "special" }), `special vs a ${needs} role`).toBe(true)
  })
})

describe("what the colleague is told", () => {
  const spoken = AgentModelFit.notice({ needs: "smart", bound: "fast", model: "spark-holo/holo3.1" })

  test("names both classes, the model, and what to DO about it", () => {
    expect(spoken).toContain("spark-holo/holo3.1")
    expect(spoken).toContain("Fast")
    expect(spoken).toContain("Smart")
    expect(spoken.toLowerCase()).toContain("carry on")
  })

  test("a notice is FINDABLE by the check that suppresses it", () => {
    expect(AgentModelFit.alreadyTold({ transcript: [spoken], model: "spark-holo/holo3.1" })).toBe(true)
  })

  test("a notice about a DIFFERENT model does not suppress this one", () => {
    expect(AgentModelFit.alreadyTold({ transcript: [spoken], model: "endpoint-a/qwen-0.5b" })).toBe(false)
  })

  test("an empty transcript has told nobody anything", () => {
    expect(AgentModelFit.alreadyTold({ transcript: [], model: "spark-holo/holo3.1" })).toBe(false)
  })

  test("a transcript that merely MENTIONS the model has not told it", () => {
    expect(
      AgentModelFit.alreadyTold({
        transcript: ["user: why are you running spark-holo/holo3.1 today?"],
        model: "spark-holo/holo3.1",
      }),
    ).toBe(false)
  })
})
