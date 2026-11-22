import { describe, expect, test } from "bun:test"
import { SelfTool } from "@novaclaw/core/tool/self"

describe("what `self` reports about reaching colleagues", () => {
  const ROSTER = [
    { id: "theron", mode: "primary" },
    { id: "bookkeeper", mode: "primary" },
    { id: "explore", mode: "subagent" },
    { id: "build", mode: "primary" },
  ]

  test("🔴 an officer with a colleague on the roster CAN address one", () => {
    expect(SelfTool.addressableByMe({ own: {}, selfID: "aris", roster: ROSTER })).toBe(true)
  })

  test("🔴 a PAUSED officer cannot, whoever is on the roster", () => {
    expect(SelfTool.addressableByMe({ own: { paused: true }, selfID: "aris", roster: ROSTER })).toBe(false)
  })

  test("⚠️ itself and sub-agents are not colleagues", () => {
    expect(
      SelfTool.addressableByMe({
        own: {},
        selfID: "aris",
        roster: [
          { id: "aris", mode: "primary" },
          { id: "explore", mode: "subagent" },
        ],
      }),
    ).toBe(false)
  })

  test("an empty roster reports false rather than throwing", () => {
    expect(SelfTool.addressableByMe({ own: {}, selfID: "aris", roster: [] })).toBe(false)
  })
})
