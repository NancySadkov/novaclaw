import { describe, expect, test } from "bun:test"
import { ReadTool } from "@novaclaw/core/tool/read"


const message = ReadTool.readFailureMessage
const PATH = "C:/glyphs/icon_400_r20_c17.png"

const byReason = (reason: string) => ({ reason })
const byCode = (code: string) => ({ code })
const byText = (text: string) => new Error(text)

describe("a MISSING file — the only cause the model itself can create", () => {
  test("says it does not exist and sends the model to list the folder", () => {
    for (const error of [byReason("NotFound"), byCode("ENOENT"), byText("ENOENT: no such file")]) {
      const text = message(error, PATH)
      expect(text).toContain(PATH)
      expect(text).toContain("does not exist")
      expect(text).toContain("list it")
      expect(text).toContain("do not guess or invent a filename")
    }
  })
})

describe("a REFUSED file — real, but not openable", () => {
  test("names permission and says re-reading will not help", () => {
    for (const error of [byReason("PermissionDenied"), byCode("EACCES"), byCode("EPERM")]) {
      const text = message(error, PATH)
      expect(text).toContain("permission denied")
      expect(text).not.toContain("do not guess or invent a filename")
      expect(text).toContain("allowed to read")
    }
  })
})

describe("a LOCKED file — the one case where retrying is genuinely right", () => {
  test("says to wait and try again, or move on", () => {
    for (const error of [
      byCode("EBUSY"),
      byText("The process cannot access the file: being used by another process"),
    ]) {
      const text = message(error, PATH)
      expect(text).toContain("locked by another process")
      expect(text).toContain("read it again")
    }
  })
})

describe("a DIRECTORY handed to a file read", () => {
  test("says what it is and what to do instead", () => {
    const text = message(byCode("EISDIR"), "C:/glyphs")
    expect(text).toContain("is a directory")
    expect(text).toContain("List it instead")
  })
})

describe("an UNRECOGNISED cause — the branch that must not pretend", () => {
  test("says the cause is unknown and offers BOTH checks", () => {
    const text = message(byCode("EIO"), PATH)
    expect(text).toContain("not one this tool recognises")
    expect(text).toContain("listing its folder")
    expect(text).toContain("may read that location")
    expect(text).not.toContain("does not exist")
  })

  test("carries the underlying text through, so a human can still diagnose it", () => {
    expect(message(byText("EIO: i/o error"), PATH)).toContain("EIO: i/o error")
  })
})
