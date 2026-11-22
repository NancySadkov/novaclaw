import { describe, expect, test } from "bun:test"
import { showsUnsetWarning } from "./computer-rules"

describe("showsUnsetWarning — the sentence that was untrue on Windows", () => {
  test("never on Windows, whatever the display is", () => {
    expect(showsUnsetWarning({ isWindows: true, display: undefined })).toBe(false)
    expect(showsUnsetWarning({ isWindows: true, display: "" })).toBe(false)
    expect(showsUnsetWarning({ isWindows: true, display: ":0" })).toBe(false)
  })

  test("on X11 it still says so when nothing is bound — the warning is not deleted, only scoped", () => {
    expect(showsUnsetWarning({ isWindows: false, display: undefined })).toBe(true)
    expect(showsUnsetWarning({ isWindows: false, display: "" })).toBe(true)
    expect(showsUnsetWarning({ isWindows: false, display: "   " })).toBe(true)
    expect(showsUnsetWarning({ isWindows: false, display: ":99" })).toBe(false)
  })
})
