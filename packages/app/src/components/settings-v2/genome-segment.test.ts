import { describe, expect, test } from "bun:test"
import { blankSegment, firstMateLine, rowsOf, setLiteral, setSystem, setValue, systemModeOf, turnCount, valueOf } from "./genome-segment"

describe("a conversation in the editor is one flat list of tagged lines", () => {
  const segment = () => ["note:keep", "system_prompt", "mate:Who are you?\nreally", "reason:She asks again.", "you:Elara.", "nolearn", 'call:websearch {"q":"x"}', "tool:r"]

  test("lines become rows, meta lines stay out of them", () => {
    expect(rowsOf(segment()).map((row) => [row.at, row.tag, row.text])).toEqual([
      [0, "note", "keep"],
      [2, "mate", "Who are you?\nreally"],
      [3, "reason", "She asks again."],
      [4, "you", "Elara."],
      [5, "nolearn", ""],
      [6, "call", 'websearch {"q":"x"}'],
      [7, "tool", "r"],
    ])
    expect(firstMateLine(segment())).toBe("Who are you?")
    expect(turnCount(segment())).toBe(4)
  })

  test("the system prompt, writer, condition and literal flag each live in one element", () => {
    const edited = segment()
    expect(systemModeOf(edited)).toBe("shared")
    setSystem(edited, "own", "Be brief.")
    expect(systemModeOf(edited)).toBe("own")
    expect(valueOf(edited, "system")).toBe("Be brief.")
    expect(edited.filter((raw) => raw.startsWith("system")).length).toBe(1)
    setSystem(edited, "none")
    expect(systemModeOf(edited)).toBe("none")
    setValue(edited, "by", "model")
    setValue(edited, "when", "PETS")
    setValue(edited, "when", "")
    setLiteral(edited, true)
    expect(edited.slice(0, 2)).toEqual(["literal", "by:model"])
    expect(valueOf(edited, "when")).toBeUndefined()
    expect(blankSegment()).toEqual(["system_prompt", "mate:", "you:"])
  })
})
