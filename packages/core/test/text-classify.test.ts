import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { TextClassifyTool } from "../src/tool/text-classify"

describe("the classify_text tool", () => {
  test("labels are required, and the model is NovaGarb's default unless one is named", () => {
    expect(() => Schema.decodeUnknownSync(TextClassifyTool.Input)({ texts: ["refund my order"] })).toThrow()
    expect(Schema.decodeUnknownSync(TextClassifyTool.Input)({ texts: ["x"], labels: ["a", "b"] }).model).toBeUndefined()
  })

  test("each text gets one line with its strongest labels", () => {
    const shown = TextClassifyTool.lines(
      ["refund my order", "the app   crashes on start " + "x".repeat(100)],
      {
        model: "thx-01",
        mode: "one",
        results: [
          [{ label: "billing", score: 0.91 }, { label: "bug", score: 0.06 }, { label: "shipping", score: 0.03 }],
          [{ label: "bug", score: 0.88 }, { label: "billing", score: 0.1 }],
        ],
      },
      2,
    )
    expect(shown[0]).toBe("thx-01, mode one:")
    expect(shown[1]).toBe('1. "refund my order" → billing 0.91, bug 0.06')
    expect(shown[2]).toStartWith('2. "the app crashes on start x')
    expect(shown[2]).toContain("…\" → bug 0.88, billing 0.10")
  })
})
