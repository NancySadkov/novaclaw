import { describe, expect, test } from "bun:test"
import { modelRef, parseModelRef } from "./agent-model"

describe("how a colleague's model is written down", () => {
  test("round-trips provider and model", () => {
    expect(modelRef({ providerID: "spark-holo", id: "holo3.1" })).toBe("spark-holo/holo3.1")
    expect(parseModelRef("spark-holo/holo3.1")).toEqual({ providerID: "spark-holo", id: "holo3.1" })
  })

  test("a model id containing a slash still parses on the FIRST slash", () => {
    expect(parseModelRef("hf/meta-llama/Llama-3")).toEqual({ providerID: "hf", id: "meta-llama/Llama-3" })
  })

  test("a malformed ref is undefined rather than half-parsed", () => {
    for (const bad of [undefined, "", "/", "holo3.1", "spark-holo/"])
      expect(parseModelRef(bad as never)).toBeUndefined()
  })
})
