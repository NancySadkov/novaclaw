import { describe, expect, test } from "bun:test"
import { AffectDictionary } from "@novaclaw/core/affect/dictionary"
import { configOf, withAdded, withChange, withReset } from "./emotion-dictionary-config"

describe("the emotion dictionary tab", () => {
  test("a change to a built-in emotion is kept as an override, and Reset takes it back", () => {
    const grief = AffectDictionary.entries(undefined).find((entry) => entry.id === "grief")!
    const changed = withChange(configOf(undefined), grief, { cap: 0.4 })
    expect(changed.overrides?.["grief"]).toEqual({ cap: 0.4 })
    const longer = withChange(changed, grief, { lifespan: null })
    expect(longer.overrides?.["grief"]).toEqual({ cap: 0.4, lifespan: null })
    expect(AffectDictionary.entries(longer).find((entry) => entry.id === "grief")).toMatchObject({ cap: 0.4, lifespan: null, changed: true })
    const reset = withReset(longer, grief)
    expect(AffectDictionary.entries(reset).find((entry) => entry.id === "grief")!.changed).toBe(false)
  })

  test("an emotion of your own is added once, changed in place and removed", () => {
    const added = withAdded(configOf({}), "  Being watched ", "👁️")!
    expect(added.custom).toEqual([{ word: "Being watched", icon: "👁️" }])
    expect(withAdded(added, "being watched", ""), "the same word twice").toBeUndefined()
    expect(withAdded(added, "Grief", ""), "a built-in word").toBeUndefined()
    const watched = AffectDictionary.entries(added).find((entry) => entry.id === "being-watched")!
    const tuned = withChange(added, watched, { decay: 30 })
    expect(tuned.custom).toEqual([{ word: "Being watched", icon: "👁️", decay: 30 }])
    expect(withReset(tuned, watched).custom).toEqual([])
  })
})
