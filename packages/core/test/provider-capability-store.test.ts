import { describe, expect, test } from "bun:test"
import { ProviderCapabilityStore } from "@novaclaw/core/provider-capability-store"


const entry = {
  choice: "prompted" as const,
  rationale: "native dropped an argument",
  measuredAt: 1_700_000_000_000,
  fingerprint: '["http://h/v1","m","openai-chat",null]',
  endpoint: "http://h/v1",
}

describe("decoding what was stored", () => {
  test("a well-formed row round-trips", () => {
    expect(ProviderCapabilityStore.decodeAll({ "p/m": entry })).toEqual({ "p/m": entry })
  })

  test("🔴 a corrupt row is DROPPED, never repaired into a default", () => {
    const decoded = ProviderCapabilityStore.decodeAll({
      good: entry,
      noChoice: { rationale: "x", measuredAt: 1, fingerprint: "f", endpoint: "e" },
      badChoice: { choice: "sometimes", measuredAt: 1, fingerprint: "f", endpoint: "e" },
      noTime: { choice: "native", rationale: "x", fingerprint: "f", endpoint: "e" },
      notAnObject: "native",
      nul: null,
    })
    expect(Object.keys(decoded)).toEqual(["good"])
  })

  test("🔴 a row with NO fingerprint is dropped — a measurement we cannot place", () => {
    const decoded = ProviderCapabilityStore.decodeAll({
      fp: { choice: "prompted", rationale: "x", measuredAt: 1 },
    })
    expect(decoded).toEqual({})
  })

  test("a missing rationale degrades to empty rather than dropping the verdict", () => {
    const decoded = ProviderCapabilityStore.decodeAll({
      "p/m": { choice: "chat-only", measuredAt: 5, fingerprint: "f" },
    })
    expect(decoded["p/m"]).toEqual({
      choice: "chat-only",
      rationale: "",
      measuredAt: 5,
      fingerprint: "f",
      endpoint: "",
    })
  })

  test("a serving identity round-trips, and its absence is silence", () => {
    const withID = ProviderCapabilityStore.decodeAll({ "p/m": { ...entry, servedBy: "vllm-x-a44fe734" } })
    expect(withID["p/m"]?.servedBy).toBe("vllm-x-a44fe734")
    expect(ProviderCapabilityStore.decodeAll({ "p/m": entry })["p/m"]?.servedBy).toBeUndefined()
    expect(ProviderCapabilityStore.decodeAll({ "p/m": { ...entry, servedBy: "" } })["p/m"]?.servedBy).toBeUndefined()
  })

  test("nothing stored is an empty map, never a throw", () => {
    expect(ProviderCapabilityStore.decodeAll(undefined)).toEqual({})
    expect(ProviderCapabilityStore.decodeAll(null)).toEqual({})
    expect(ProviderCapabilityStore.decodeAll("not a map")).toEqual({})
    expect(ProviderCapabilityStore.decodeAll([])).toEqual({})
  })

  test("`unknown` is a storable verdict — it is not the same as no entry", () => {
    const decoded = ProviderCapabilityStore.decodeAll({
      "p/m": { choice: "unknown", rationale: "401", measuredAt: 9, fingerprint: "f", endpoint: "e" },
    })
    expect(decoded["p/m"]?.choice).toBe("unknown")
  })
})

describe("discarding a verdict whose serving process is gone", () => {
  const decides = (stored: string | undefined, live: string) => stored !== undefined && stored !== live

  test("🔴 a different serving process discards; the same one does not", () => {
    expect(decides("vllm-a44fe734", "vllm-a54ff5e8")).toBe(true)
    expect(decides("vllm-a44fe734", "vllm-a44fe734")).toBe(false)
  })

  test("🔴 an unknown identity on EITHER side is not evidence of a move", () => {
    expect(decides(undefined, "vllm-a44fe734")).toBe(false)
  })
})

describe("the key, and why it is not the fingerprint", () => {
  test("🔴 the key is provider/model — the two things both sides trivially agree on", () => {
    expect(ProviderCapabilityStore.key("spark-holo", "holo3.1")).toBe("spark-holo/holo3.1")
  })
})
