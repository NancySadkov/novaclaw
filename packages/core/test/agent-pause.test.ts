import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const here = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.resolve(here, "../src", rel), "utf8")
const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")

describe("disabled pauses, it does not remove", () => {
  const plugin = code(read("config/plugin/agent.ts"))
  const permission = code(read("permission.ts"))
  const agent = code(read("agent.ts"))

  test("the config door MARKS the agent instead of removing it", () => {
    expect(plugin).toContain("AgentV2.effectivePausedFromStored(stored)")
    expect(plugin).toMatch(/record\.paused\s*=\s*value/)
    expect(plugin).not.toContain("draft.remove(agentID)")
  })

  test("a paused colleague is denied through the SAME ruleset as a missing one", () => {
    expect(permission).toContain("agent?.paused === true) return missingAgentPermissions")
    expect(permission).toContain("agent?.permissions ?? missingAgentPermissions")
  })

  test("a paused colleague is never the instance's fallback agent", () => {
    expect(agent).toContain("agent.paused !== true")
  })

  test("but it is STILL A COLLEAGUE — it stays on the roster, which is what holds its id", () => {
    const from = agent.indexOf("export const isColleague")
    const isColleague = agent.slice(from, agent.indexOf("export const", from + 10))
    expect(isColleague).toContain("POSTURE_IDS")
    expect(isColleague).not.toContain("paused")
  })
})
