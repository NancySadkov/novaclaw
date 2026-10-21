import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

describe("the composer's default chat belongs to a colleague", () => {
  const source = readFileSync(new URL("./local.tsx", import.meta.url), "utf8")
  const list = source.slice(source.indexOf("const list = createMemo"), source.indexOf("const connected = createMemo"))

  test("🔴 the posture ids are filtered out of the composer's agent list", () => {
    expect(list).toContain("AgentV2.isColleague({ ...item, id: item.name })")
    expect(list).not.toContain('item.mode !== "subagent" && !item.hidden)')
  })

  test("🔴 the GOVERNING officer leads, so this door and the home launcher's agree", () => {
    expect(list).toContain("AgentV2.DEFAULT_COLLEAGUE_ID")
    expect(source).toContain('import { AgentV2 } from "@novaclaw/core/agent"')
  })

  test("…and the launcher it is matched against still says the same thing", () => {
    const launcher = readFileSync(new URL("../pages/home-screen/new-agent-bar.tsx", import.meta.url), "utf8")
    expect(launcher).toContain("AgentV2.DEFAULT_COLLEAGUE_ID")
  })

  test("a persisted preference that is no longer a colleague is replaced, not reused", () => {
    expect(source).toContain("if (items.some((item) => item.name === store.current)) return")
    expect(source).toContain('setStore("current", items[0]?.name)')
  })
})
