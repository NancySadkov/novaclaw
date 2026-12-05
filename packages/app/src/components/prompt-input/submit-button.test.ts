import { describe, expect, test } from "bun:test"
import { submitButtonOf } from "./submit-button"

const at = (working: boolean, blank: boolean, resuming = false, stopFlight = false) =>
  submitButtonOf({ working, blank, resuming, stopFlight })

describe("the composer's send button", () => {
  test("🔴 while the colleague works, typed text is sent without stopping it; only an empty composer offers Stop", () => {
    expect(at(true, false)).toBe("send")
    expect(at(true, true)).toBe("stop")
  })

  test("idle it sends, an empty composer can resume, and a stop in flight shows a spinner", () => {
    expect(at(false, false)).toBe("send")
    expect(at(false, true, true)).toBe("play")
    expect(at(true, false, false, true)).toBe("spinner")
  })
})
