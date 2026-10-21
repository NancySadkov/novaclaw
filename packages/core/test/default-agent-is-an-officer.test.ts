import { describe, expect, test } from "bun:test"
import { AgentV2 } from "@novaclaw/core/agent"


describe("who owns a chat nobody attributed", () => {
  test("🔴 the default colleague is Nova, and Nova is an officer", () => {
    expect(AgentV2.DEFAULT_COLLEAGUE_ID).toBe(AgentV2.NOVA_ID)
    expect(AgentV2.isColleague({ id: AgentV2.DEFAULT_COLLEAGUE_ID, mode: "primary" })).toBe(true)
  })

  test("🔴 the default is NOT a posture", () => {
    expect(AgentV2.POSTURE_IDS.has(AgentV2.DEFAULT_COLLEAGUE_ID)).toBe(false)
    expect(AgentV2.POSTURE_IDS.has(AgentV2.BUILD_ID)).toBe(true)
    expect(AgentV2.isColleague({ id: AgentV2.BUILD_ID, mode: "primary" })).toBe(false)
  })

  test("🔴 a retired id is a RETIRED id — kept as vocabulary, not as an agent", () => {
    expect(String(AgentV2.BUILD_ID)).toBe("build")
    expect(AgentV2.POSTURE_IDS.has("plan")).toBe(true)
    for (const retired of [AgentV2.BUILD_ID, "plan"])
      expect(AgentV2.isColleague({ id: retired, mode: "primary" }), `${retired} reads as a colleague`).toBe(false)
  })

  test("🔴 no second name for a retired id survives as a default", () => {
    expect("defaultID" in AgentV2, "a retired id is aliased again").toBe(false)
  })
})
