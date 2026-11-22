import { describe, expect, test } from "bun:test"
import { Speakable } from "../src/novagarb/speakable"

describe("a markdown reply as speech", () => {
  test("code, links, marks and tables are left out; the words stay", () => {
    const spoken = Speakable.fromMarkdown(
      [
        "## Done",
        "",
        "I fixed **the bug** in `runner.ts` and it _works_ now. See [the report](notes/report.md) or https://example.com/x?y=1.",
        "",
        "```ts",
        "const secret = 1",
        "```",
        "",
        "- first point",
        "2. second point",
        "",
        "| a | b |",
        "|---|---|",
        "| 1 | 2 |",
        "![chart](media/chart.png)",
      ].join("\n"),
    )
    expect(spoken).toContain("Done")
    expect(spoken).toContain("I fixed the bug in runner.ts and it works now. See the report or")
    expect(spoken).toContain("first point")
    expect(spoken).toContain("second point")
    for (const absent of ["secret", "```", "**", "https://", "notes/report.md", "chart", "##", "---", "`"])
      expect(spoken).not.toContain(absent)
  })

  test("a reply that is only code says nothing, and a long one is cut at a sentence", () => {
    expect(Speakable.fromMarkdown("```\nls -la\n```")).toBe("")
    const long = Speakable.fromMarkdown("One sentence here. ".repeat(600))
    expect(long.length).toBeLessThanOrEqual(Speakable.MAX_CHARS)
    expect(long.endsWith("here.")).toBe(true)
  })
})
