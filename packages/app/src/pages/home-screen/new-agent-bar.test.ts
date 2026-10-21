import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { AgentV2 } from "@novaclaw/core/agent"
import { roster } from "@/apps/contacts"


const source = fs.readFileSync(path.join(import.meta.dir, "new-agent-bar.tsx"), "utf8")

const AGENTS = [
  { id: "wren", name: "Wren", mode: "primary" as const, hidden: false },
  { id: "build", mode: "primary" as const, hidden: false },
  { id: "plan", mode: "primary" as const, hidden: false },
  { id: "nova", name: "Nova", mode: "primary" as const, hidden: false },
  { id: "explore", mode: "subagent" as const, hidden: false },
  { id: "title", mode: "primary" as const, hidden: true },
]

describe("what the launcher opens", () => {
  test("🔴 the default is Nova BY NAME, not by roster position", () => {
    expect(source).toContain("option.id === AgentV2.DEFAULT_COLLEAGUE_ID")
    expect(source).not.toContain("chosenAgent() ?? agentOptions()[0]?.id")
  })

  test("🔴 a click with no colleague resolved REFUSES instead of spawning", () => {
    expect(source).toContain("if (id === undefined)")
    expect(source).toContain("home.newAgent.noColleagues")
    expect(source.indexOf("if (id === undefined)")).toBeLessThan(source.indexOf("void agent.spawn(id,"))
    expect(source).not.toContain("agent.spawn(undefined")
  })

  test("🔴 the picker offers officers only — no posture, no sub-agent, no machinery", () => {
    const offered = roster(AGENTS).map((view) => view.id)
    expect(offered).toContain("nova")
    expect(offered).toContain("wren")
    for (const ghost of ["build", "plan", "explore", "title"]) expect(offered).not.toContain(ghost)
  })

  test("Nova is offered first, and is the one the default resolves to", () => {
    const offered = roster(AGENTS).map((view) => view.id)
    expect(offered[0]).toBe(AgentV2.DEFAULT_COLLEAGUE_ID)
  })

  test('🔴 the chat is titled with the colleague\'s NAME, not left as "New session"', () => {
    expect(source).toContain("title: agentTitle(agentID)")
    expect(source).toContain("agentOptions().find((option) => option.id === id)?.name")
    expect(source).toContain("agentName?.trim() || id")
  })

  test("⚠️ the fallback is still an OFFICER when Nova is absent", () => {
    const withoutNova = AGENTS.filter((agent) => agent.id !== "nova")
    const offered = roster(withoutNova).map((view) => view.id)
    expect(offered.length).toBeGreaterThan(0)
    for (const ghost of ["build", "plan"]) expect(offered).not.toContain(ghost)
  })
})
