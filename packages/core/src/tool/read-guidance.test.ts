import { describe, expect, test } from "bun:test"
import { ReadGuidance } from "./read-guidance"

describe("guidance", () => {
  test("truncated read tells the model to continue from next offset", () => {
    const note = ReadGuidance.guidance({ truncated: true, offset: 1, lines: 2000, bytes: 50_000, next: 2001 })
    expect(note).toContain("offset 2001")
    expect(note).toContain("chunks")
    expect(note).toContain("lines 1-2000")
  })

  test("truncated without explicit next falls back to last+1", () => {
    const note = ReadGuidance.guidance({ truncated: true, offset: 10, lines: 5, bytes: 100 })
    expect(note).toContain("offset 15")
  })

  test("large whole-file read warns about context, not chunking-by-next", () => {
    const note = ReadGuidance.guidance({ truncated: false, offset: 1, lines: 1600, bytes: 30_000 })
    expect(note).toContain("significant part of your context")
    expect(note).toContain("offset")
  })

  test("large by bytes alone still warns", () => {
    const note = ReadGuidance.guidance({
      truncated: false,
      offset: 1,
      lines: 10,
      bytes: ReadGuidance.LARGE_READ_BYTES,
    })
    expect(note).toBeDefined()
  })

  test("small read produces no warning", () => {
    expect(ReadGuidance.guidance({ truncated: false, offset: 1, lines: 40, bytes: 2_000 })).toBeUndefined()
  })
})

describe("where a page sits in its file", () => {
  test("a middle page says how far into the file it ends and how much remains", () => {
    const note = ReadGuidance.guidance({
      truncated: true,
      offset: 831,
      lines: 400,
      bytes: 19_000,
      next: 1231,
      size: 2 * 1024 * 1024,
      through: 512 * 1024,
    })
    expect(note).toContain("lines 831-1230")
    expect(note).toContain("25% of the way into the 2.0 MB file")
    expect(note).toContain("1.5 MB remain")
    expect(note).toContain("offset 1231")
    expect(note).not.toContain("END")
  })

  test("the last page of a paged read says it is the end of the file", () => {
    const note = ReadGuidance.guidance({
      truncated: false,
      offset: 2431,
      lines: 120,
      bytes: 4_000,
      size: 300_000,
      through: 300_000,
    })
    expect(note).toContain("Lines 2431-2550 are the END of the file")
    expect(note).toContain("293 KB file")
    expect(note).toContain("no next page")
  })

  test("amounts read as a person would say them", () => {
    expect(ReadGuidance.amount(900)).toBe("900 bytes")
    expect(ReadGuidance.amount(54_028)).toBe("53 KB")
    expect(ReadGuidance.amount(3 * 1024 * 1024)).toBe("3.0 MB")
  })
})

describe("forText", () => {
  test("derives line/byte stats and warns when truncated", () => {
    const note = ReadGuidance.forText({ text: "a\nb\nc", truncated: true, offset: 1, next: 4 })
    expect(note).toContain("offset 4")
  })

  test("no warning for a small whole-file read", () => {
    expect(ReadGuidance.forText({ text: "small file", truncated: false, offset: 1 })).toBeUndefined()
  })

  test("warns for a large whole-file read", () => {
    const note = ReadGuidance.forText({ text: "x\n".repeat(2_000), truncated: false, offset: 1 })
    expect(note).toContain("significant part of your context")
  })
})
