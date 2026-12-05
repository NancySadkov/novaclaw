import { describe, expect, test } from "bun:test"
import { AffectCatalog } from "@novaclaw/core/affect/catalog"
import { AffectFace } from "@novaclaw/core/affect/face"
import { Emotion } from "@novaclaw/core/emotion"

describe("the face follows the strongest feeling", () => {
  test("🔴 every built-in emotion has a face that exists, so a new emotion cannot ship faceless", () => {
    const missing = AffectCatalog.EMOTIONS.filter((emotion) => Emotion.byId(AffectFace.FACES[emotion.id] ?? "") === undefined)
    expect(missing.map((emotion) => emotion.id)).toEqual([])
    expect(Object.keys(AffectFace.FACES).filter((id) => AffectCatalog.byId(id) === undefined)).toEqual([])
  })

  test("the strongest feeling wins; a trace below the floor shows nothing", () => {
    const felt = [
      { emotion: "curious", name: "Curious", intensity: 0.2 },
      { emotion: "annoyed", name: "Annoyed", intensity: 0.6 },
      { emotion: "happy", name: "Happy", intensity: 0.01 },
    ]
    expect(AffectFace.faceOf(felt)).toBe("frustrated")
    expect(AffectFace.faceOf([{ emotion: "happy", name: "Happy", intensity: 0.01 }])).toBe(Emotion.NEUTRAL)
    expect(AffectFace.faceOf([])).toBe(Emotion.NEUTRAL)
  })

  test("a custom emotion takes the closest face by its word, or the colleague's own synonym", () => {
    expect(AffectFace.faceOf([{ emotion: "worry", name: "worry", intensity: 0.5 }])).toBe(
      Emotion.expressed("worry")?.id ?? Emotion.NEUTRAL,
    )
    expect(AffectFace.faceOf([{ emotion: "being-watched", name: "being watched", intensity: 0.5 }], { "being watched": "suspicious" })).toBe(
      "suspicious",
    )
  })
})
