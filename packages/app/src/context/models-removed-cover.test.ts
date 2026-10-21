import { describe, expect, test } from "bun:test"
import { pruneCovers } from "./models-covers"


describe("a removed-model cover expires when the server agrees", () => {
  test("kept while the server still lists the model — the sync gap", () => {
    expect(pruneCovers({ removed: ["openai:gpt-4"], listed: ["openai:gpt-4", "openai:gpt-3"] })).toBeUndefined()
  })

  test("🔴 dropped once the catalog no longer carries it — so a re-add is VISIBLE", () => {
    expect(pruneCovers({ removed: ["openai:gpt-4"], listed: ["openai:gpt-3"] })).toEqual([])
  })

  test("only the confirmed one is dropped — a second pending delete keeps its cover", () => {
    expect(pruneCovers({ removed: ["a:1", "b:2"], listed: ["b:2", "c:3"] })).toEqual(["b:2"])
  })

  test("no change returns undefined, so the effect does not write its own dependency", () => {
    expect(pruneCovers({ removed: ["a:1"], listed: ["a:1"] })).toBeUndefined()
    expect(pruneCovers({ removed: [], listed: ["a:1"] })).toBeUndefined()
  })

  test("⚠️ an EMPTY catalog changes nothing — providers have not loaded yet", () => {
    expect(pruneCovers({ removed: ["a:1", "b:2"], listed: [] })).toBeUndefined()
  })

  test("NEGATIVE CONTROL: the reader would notice if pruning stopped happening", () => {
    const pruned = pruneCovers({ removed: ["gone:1"], listed: ["still:1"] })
    expect(pruned).toBeDefined()
    expect(pruned).not.toContain("gone:1")
  })
})
