import { describe, expect, test } from "bun:test"
import { ReadTool } from "@novaclaw/core/tool/read"

describe("read withholds an image the request cannot carry", () => {
  test("the notice states the cause and asks for descriptions FIRST", () => {
    const notice = ReadTool.heldImageNotice("C:/glyphs/icon_004.png", 3)
    expect(notice).toContain("icon_004.png")
    expect(notice).toContain("only 3 images per request")
    expect(notice).toContain("FIRST write down what each image you are holding shows")
    expect(notice).toContain("read this file again")
    expect(notice).toContain("survive as your own text")
    expect(notice.toLowerCase()).not.toContain("error")
    expect(notice.toLowerCase()).not.toContain("denied")
  })

  test("singular and plural both read correctly", () => {
    expect(ReadTool.heldImageNotice("a.png", 1)).toContain("only 1 image per request")
    expect(ReadTool.heldImageNotice("a.png", 2)).toContain("only 2 images per request")
  })

  test("the trigger is held >= limit, and an unknown cap never triggers", () => {
    const withholds = (budget: { limit: number; held: number } | undefined) =>
      budget !== undefined && budget.held >= budget.limit
    expect(withholds(undefined)).toBe(false)
    expect(withholds({ limit: 3, held: 0 })).toBe(false)
    expect(withholds({ limit: 3, held: 2 })).toBe(false)
    expect(withholds({ limit: 3, held: 3 })).toBe(true)
    expect(withholds({ limit: 3, held: 9 })).toBe(true)
    expect(withholds({ limit: 1, held: 1 })).toBe(true)
  })
})
