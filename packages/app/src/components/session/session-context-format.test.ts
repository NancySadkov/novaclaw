import { describe, expect, it } from "bun:test"
import { createSessionContextFormatter } from "./session-context-format"

describe("createSessionContextFormatter.time", () => {
  const fmt = createSessionContextFormatter("en-US")

  it("formats epoch millis", () => {
    expect(fmt.time(Date.parse("2026-07-24T01:45:56.545Z"))).not.toBe("—")
  })

  it("tolerates an ISO string without throwing", () => {
    const iso = "2026-07-24T01:45:56.545Z"
    expect(() => fmt.time(iso)).not.toThrow()
    expect(fmt.time(iso)).toBe(fmt.time(Date.parse(iso)))
    expect(fmt.time(iso)).not.toBe("—")
  })

  it("renders a dash for empty/invalid times", () => {
    expect(fmt.time(undefined)).toBe("—")
    expect(fmt.time(null)).toBe("—")
    expect(fmt.time("")).toBe("—")
    expect(fmt.time("not-a-date")).toBe("—")
  })

  it("keeps epoch zero as a real instant", () => {
    expect(fmt.time(0)).not.toBe("—")
  })
})
