import { describe, expect, test } from "bun:test"
import { drawableBy } from "./emoji-support"

const font = (widths: Record<string, number>) => (text: string) => widths[text] ?? 44

describe("which emoji this device can draw", () => {
  const drawable = drawableBy(
    font({ "\u{10FFFD}": 20.66, "\u{1F600}": 44, "\u{1FAEB}": 20.66, "\u{1F600}\u200D\u{1F600}": 88, "\u{1F468}\u200D\u{1F466}": 32.5, "\u{1F1FA}\u{1F1E6}": 30 }),
  )

  test("an emoji the font has no glyph for is hidden", () => {
    expect(drawable("\u{1FAEB}")).toBe(false)
    expect(drawable("\u{1F600}")).toBe(true)
  })

  test("a joined emoji that falls apart into several glyphs is hidden, a narrower real glyph is kept", () => {
    expect(drawable("\u{1F600}\u200D\u{1F600}")).toBe(false)
    expect(drawable("\u{1F468}\u200D\u{1F466}")).toBe(true)
  })

  test("a flag drawn as two letters is kept, since the colleague still gets the flag", () => {
    expect(drawable("\u{1F1FA}\u{1F1E6}")).toBe(true)
  })

  test("without a way to measure, or a font that draws nothing at all, every emoji is offered", () => {
    expect(drawableBy(undefined)("\u{1FAEB}")).toBe(true)
    expect(drawableBy(() => 10)("\u{1FAEB}")).toBe(true)
  })
})
