import { describe, expect, it } from "bun:test"
import { SessionTitle } from "@novaclaw/core/session/title"

describe("SessionTitle.forked", () => {
  it("appends the first fork marker", () => {
    expect(SessionTitle.forked("Parser bug fix")).toBe("Parser bug fix (fork #1)")
  })

  it("increments an existing fork marker", () => {
    expect(SessionTitle.forked("Parser bug fix (fork #1)")).toBe("Parser bug fix (fork #2)")
    expect(SessionTitle.forked("Parser bug fix (fork #41)")).toBe("Parser bug fix (fork #42)")
  })
})
