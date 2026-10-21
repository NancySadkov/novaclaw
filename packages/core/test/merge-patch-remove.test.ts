import { describe, expect, test } from "bun:test"
import { MergePatch } from "@novaclaw/core/merge-patch"

describe("MergePatch.removeAt", () => {
  test("removes a top-level key and leaves the rest", () => {
    expect(MergePatch.removeAt({ a: 1, b: 2 }, ["a"])).toEqual({ value: { b: 2 } })
  })

  test("removes a nested key without disturbing its siblings or ancestors", () => {
    const base = { mcp: { timeout: { startup: 5 }, servers: { keep: { type: "local" }, drop: { type: "local" } } } }
    expect(MergePatch.removeAt(base, ["mcp", "servers", "drop"])).toEqual({
      value: { mcp: { timeout: { startup: 5 }, servers: { keep: { type: "local" } } } },
    })
  })

  test("does not mutate the input — the caller may still need the pre-removal value", () => {
    const base = { a: { b: 1, c: 2 } }
    const result = MergePatch.removeAt(base, ["a", "b"])
    expect(result).toEqual({ value: { a: { c: 2 } } })
    expect(base).toEqual({ a: { b: 1, c: 2 } })
  })

  test("a path that names nothing yields undefined, at every depth", () => {
    expect(MergePatch.removeAt({ a: 1 }, ["b"])).toBeUndefined()
    expect(MergePatch.removeAt({ a: { b: 1 } }, ["a", "c"])).toBeUndefined()
    expect(MergePatch.removeAt({ a: { b: 1 } }, ["a", "b", "c"])).toBeUndefined()
    expect(MergePatch.removeAt({ a: 1 }, [])).toBeUndefined()
    expect(MergePatch.removeAt(undefined, ["a"])).toBeUndefined()
    expect(MergePatch.removeAt(null, ["a"])).toBeUndefined()
  })

  test("removes a key whose value is null", () => {
    expect(MergePatch.removeAt({ a: null, b: 1 }, ["a"])).toEqual({ value: { b: 1 } })
  })

  test("refuses to index or descend into an array", () => {
    expect(MergePatch.removeAt({ skills: ["a", "b"] }, ["skills", "0"])).toBeUndefined()
    expect(MergePatch.removeAt({ skills: ["a", "b"] }, ["skills", "0", "x"])).toBeUndefined()
    expect(MergePatch.removeAt({ skills: ["a"], keep: 1 }, ["skills"])).toEqual({ value: { keep: 1 } })
  })

  test("segments carrying dots, slashes and colons address exactly one key", () => {
    const base = {
      providers: {
        "spark-holo": {
          models: { "holo3.1": { name: "Holo" }, "hf.co/unsloth/Qwen3.6:UD-Q4": { name: "Qwen" } },
        },
      },
    }
    expect(MergePatch.removeAt(base, ["providers", "spark-holo", "models", "holo3.1"])).toEqual({
      value: { providers: { "spark-holo": { models: { "hf.co/unsloth/Qwen3.6:UD-Q4": { name: "Qwen" } } } } },
    })
    expect(MergePatch.removeAt(base, ["providers.spark-holo.models.holo3.1"])).toBeUndefined()
  })

  test("showPath quotes each segment so an id with a separator is legible in an error", () => {
    expect(MergePatch.showPath(["providers", "spark-holo", "models", "holo3.1"])).toBe(
      '"providers" → "spark-holo" → "models" → "holo3.1"',
    )
  })
})
