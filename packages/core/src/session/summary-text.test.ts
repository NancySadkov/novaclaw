import { describe, expect, test } from "bun:test"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { SummaryText } from "@novaclaw/core/session/summary-text"

describe("a summary answer never stores the instruction's wrapper", () => {
  test("a template-wrapped answer is unwrapped, not dropped or rendered as an inert element", () => {
    const wrapped = "\n\n<template>\n## Goal\n- Ship the build\n\n## Progress\n- done\n</template>\n"
    expect(SummaryText.unwrap(wrapped)).toBe("## Goal\n- Ship the build\n\n## Progress\n- done")
    expect(SessionCompaction.asSummary(wrapped) as string).toBe("## Goal\n- Ship the build\n\n## Progress\n- done")
  })

  test("a previous-summary wrapper is unwrapped too", () => {
    expect(SummaryText.unwrap("<previous-summary>\n## Goal\n- x\n</previous-summary>")).toBe("## Goal\n- x")
  })

  test("plain answers are only trimmed", () => {
    expect(SummaryText.unwrap("  ## Goal\n- x  \n")).toBe("## Goal\n- x")
    expect(SessionCompaction.asSummary("## Goal\n- x") as string).toBe("## Goal\n- x")
  })

  test("an empty wrapper is not a summary", () => {
    expect(SummaryText.unwrap(" <template> \n </template> ")).toBe("")
    expect(SessionCompaction.asSummary(" <template> \n </template> ")).toBeUndefined()
    expect(SessionCompaction.asSummary("   ")).toBeUndefined()
  })

  test("prose that merely mentions template markup is left alone", () => {
    const prose = "## Goal\n- compare `<template>` handling against the editor"
    expect(SummaryText.unwrap(prose)).toBe(prose)
  })
})
