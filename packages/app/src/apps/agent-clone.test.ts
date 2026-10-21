import { describe, expect, test } from "bun:test"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { cloneAgent, clonedFields, NOT_CLONED, ProtectedAgentCloneRefusal, planClone } from "./agent-clone"
import type { AgentLike } from "./contacts"

const source: AgentLike = {
  id: "theron",
  system: "Own the books. Never move money without approval.",
  name: "Theron",
  title: "Bookkeeper",
  avatar: "📒",
  mode: "primary",
  hidden: false,
}

describe("what a clone inherits", () => {
  test("Nova cannot be cloned through planning or persistence", async () => {
    const nova: AgentLike = { ...source, id: "nova", name: "Nova" }
    expect(() => planClone({ source: nova, taken: [], random: () => 0 })).toThrow(ProtectedAgentCloneRefusal)
    expect(() => planClone({ source: { ...source, id: "owner" }, taken: [], random: () => 0 })).toThrow(
      ProtectedAgentCloneRefusal,
    )
    let wrote = false
    await expect(
      cloneAgent({
        source: nova,
        roster: [nova],
        random: () => 0,
        updateConfig: async () => {
          wrote = true
        },
      }),
    ).rejects.toThrow("deploy a separate NovaClaw instance")
    expect(wrote).toBe(false)
  })

  test("every surface writes the same planned clone patch", async () => {
    const writes: unknown[] = []
    const clone = await cloneAgent({
      source,
      roster: [source, { id: "alexios", name: "Alexios", mode: "primary", hidden: false }],
      random: () => 0,
      updateConfig: async (patch) => {
        writes.push(patch)
      },
    })
    expect(writes).toEqual([{ agents: { [clone.id]: clone.fragment } }])
    expect(clone.id).not.toBe("alexios")
  })

  test("the BRIEF — job instructions, face, memory setting", () => {
    const clone = planClone({ source, taken: [], random: () => 0 })
    expect(clone.fragment).toMatchObject({
      system: "Own the books. Never move money without approval.",
      title: "Bookkeeper",
      avatar: "📒",
      mode: "primary",
    })
  })

  test("NOT the identity — a fresh id and a fresh name from the pool", () => {
    const clone = planClone({ source, taken: [], random: () => 0 })
    expect(clone.id).not.toBe("theron")
    expect(clone.name).not.toBe("Theron")
    expect(clone.fragment["name"]).toBe(clone.name)
  })

  test("the name avoids every name already in the roster, ids and display names alike", () => {
    const first = planClone({ source, taken: [], random: () => 0 })
    const second = planClone({ source, taken: [first.id, first.name], random: () => 0 })
    expect(second.id).not.toBe(first.id)
  })

  test("an absent field stays absent rather than becoming an empty string", () => {
    const bare = { id: "kallias", mode: "primary" } as unknown as AgentLike
    const clone = planClone({ source: bare, taken: [], random: () => 0 })
    expect(Object.keys(clone.fragment).sort()).toEqual(["mode", "name"])
  })

  test("a clone of a colleague is a colleague, never staff", () => {
    const bare: AgentLike = { id: "kallias", mode: "primary", hidden: false }
    expect(planClone({ source: bare, taken: [], random: () => 0 }).fragment["mode"]).toBe("primary")
  })


  test("the BEHAVIOUR fields come too — model, archiving, step budget", () => {
    const tuned = {
      ...source,
      model: { providerID: "spark-holo", id: "holo3.1", variant: "high" },
      color: "#ff0000",
      steps: 12,
      description: "Keeps the books.",
    } as unknown as AgentLike
    expect(planClone({ source: tuned, taken: [], random: () => 0 }).fragment).toMatchObject({
      model: "spark-holo/holo3.1",
      variant: "high",
      color: "#ff0000",
      steps: 12,
      description: "Keeps the books.",
    })
  })

  test("the CONFIG BAG wins over the rendered view — it is the whole brief", () => {
    const viewOnly = { ...source, title: "Rendered title" } as unknown as AgentLike
    const withBag = {
      ...viewOnly,
      config: { title: "Real title", steps: 12, system: "You keep the books.", mode: "primary" },
    } as unknown as AgentLike
    expect(planClone({ source: withBag, taken: [], random: () => 0 }).fragment).toMatchObject({
      title: "Real title",
      steps: 12,
    })
    expect(planClone({ source: viewOnly, taken: [], random: () => 0 }).fragment["title"]).toBe("Rendered title")
  })

  test("false and 0 survive — a falsy value is a SETTING, not an absence", () => {
    const off = { ...source, hidden: false } as unknown as AgentLike
    const fragment = planClone({ source: off, taken: [], random: () => 0 }).fragment
    expect(fragment["hidden"]).toBe(false)
  })
})

describe("every config field is carried or deliberately excluded", () => {
  test("no field of ConfigAgent.Info is unaccounted for", () => {
    const schema = Object.keys(ConfigAgent.Info.fields).sort()
    const accounted = [...clonedFields(), ...Object.keys(NOT_CLONED)].sort()
    expect(accounted).toEqual(schema)
  })

  test("each exclusion carries its REASON, not just its name", () => {
    for (const [field, why] of Object.entries(NOT_CLONED)) {
      expect({ field, hasReason: why.length > 12 }).toEqual({ field, hasReason: true })
    }
  })

  test("NEGATIVE CONTROL: the schema really does expose its keys", () => {
    expect(Object.keys(ConfigAgent.Info.fields).length).toBeGreaterThan(10)
    expect(clonedFields()).toContain("model")
  })
})

describe("a clone carries no identity artifacts forward", () => {
  const other = "D:/remote-novaclaw/data/scratch/daedalus/*"
  const resolved = (id: string): AgentLike =>
    ({
      id,
      name: "Daedalus",
      title: "Engineer",
      mode: "primary",
      avatar: "/api/agent/daedalus/avatar?v=65337e00",
      description: "Daedalus, Engineer.",
      directory: "C:\\Users\\nangl\\d\\code\\llm",
      permissions: [
        { action: "external_directory_read", resource: other, effect: "allow" },
        { action: "external_directory_write", resource: other, effect: "allow" },
        { action: "external_directory_write", resource: "*", effect: "ask" },
      ],
    }) as unknown as AgentLike

  test("a derived avatar route does not cross the identity boundary", () => {
    const clone = planClone({ source: resolved("daedalus"), taken: [], random: () => 0 })
    expect(clone.fragment["avatar"]).toBeUndefined()
    expect(JSON.stringify(clone.fragment)).not.toContain("daedalus/avatar")
  })

  test("an AUTHORED avatar still carries — the rule is derived, not absent", () => {
    const authored = { ...resolved("daedalus"), avatar: "📒" } as unknown as AgentLike
    expect(planClone({ source: authored, taken: [], random: () => 0 }).fragment["avatar"]).toBe("📒")
  })

  test("stripping the source's scratch grant is PAIRED with granting the clone's own", () => {
    const clone = planClone({ source: resolved("daedalus"), taken: [], random: () => 0 })
    const text = JSON.stringify(clone.fragment["permissions"])
    expect(text).not.toContain("scratch/daedalus")
    expect(text).toContain(`scratch/${clone.id}`)
    expect(text).toContain("D:/remote-novaclaw/data")
  })

  test("the source's CHECKOUT does not cross — a clone starts in its own scratch", () => {
    const clone = planClone({ source: resolved("daedalus"), taken: [], random: () => 0 })
    expect(clone.fragment["directory"]).toBeUndefined()
    expect(JSON.stringify(clone.fragment)).not.toContain("code\\llm")
    // Dropping it is not a downgrade, and that claim is not load-bearing on this test: with no
    // `directory`, `AgentWorkspace.folderFor` resolves the colleague to `Scratch.forAgent(id)`, which
    // `packages/core/test/agent-workspace.test.ts` already pins. The clone is productive on turn one.
  })

  test("NEGATIVE CONTROL: the source really carried a directory, so the exclusion is not vacuous", () => {
    expect((resolved("daedalus") as unknown as { directory?: string }).directory).toBeTruthy()
    expect(NOT_CLONED.directory).toMatch(/\S/)
  })

  test("NEGATIVE CONTROL: the source really carried a scratch grant, so the strip is not vacuous", () => {
    const carried = (resolved("daedalus") as unknown as { permissions: { resource: string }[] }).permissions
    expect(carried.some((rule) => rule.resource.endsWith("scratch/daedalus/*"))).toBe(true)
    expect(planClone({ source: resolved("daedalus"), taken: [], random: () => 0 }).id.length).toBeGreaterThan(2)
  })
})
