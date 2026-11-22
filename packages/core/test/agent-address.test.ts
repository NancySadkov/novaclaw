import { describe, expect, test } from "bun:test"
import { AgentV2 } from "@novaclaw/core/agent"

const roster = [
  { id: "xenia", name: "Elara" },
  { id: "agt_5c1d", name: "Myron" },
  { id: "nova", name: "Nova" },
]

describe("an agent is addressed by its name; its id is an internal key", () => {
  test("a name finds the agent in any case, and an old id still resolves for history", () => {
    expect(AgentV2.findByAddress(roster, " elara ")?.id).toBe("xenia")
    expect(AgentV2.findByAddress(roster, "MYRON")?.id).toBe("agt_5c1d")
    expect(AgentV2.findByAddress(roster, "xenia")?.id).toBe("xenia")
    expect(AgentV2.findByAddress(roster, "nobody")).toBeUndefined()
    expect(AgentV2.idOf(roster, "Nova")).toBe("nova")
    expect(AgentV2.idOf(roster, " ghost ")).toBe("ghost")
  })

  test("a name wins over an id that spells it, so a renamed agent never shadows another", () => {
    const tricky = [
      { id: "elara", name: "Ione" },
      { id: "xenia", name: "Elara" },
    ]
    expect(AgentV2.findByAddress(tricky, "Elara")?.id).toBe("xenia")
  })

  test("an id is shown as the current name", () => {
    expect(AgentV2.nameOf("xenia", roster)).toBe("Elara")
    expect(AgentV2.nameOf("agt_unknown", roster)).toBe("agt_unknown")
  })

  test("a taken name is reported, but an agent may keep its own", () => {
    expect(AgentV2.nameTakenBy(roster, "ELARA", "agt_5c1d")?.id).toBe("xenia")
    expect(AgentV2.nameTakenBy(roster, "Elara", "xenia")).toBeUndefined()
    expect(AgentV2.nameTakenBy(roster, "xenia", "agt_5c1d")).toBeUndefined()
  })

  test("a minted id carries no name, so a rename can never leave it stale", () => {
    const ids = new Set(Array.from({ length: 50 }, () => String(AgentV2.mintID())))
    expect(ids.size).toBe(50)
    for (const id of ids) {
      expect(id).toMatch(/^agt_[0-9a-f]{16}$/)
    }
  })
})
