import fs from "node:fs"
import path from "node:path"
import { describe, expect, test } from "bun:test"
import { AgentV2 } from "@novaclaw/core/agent"
import { OfficerName } from "@novaclaw/core/agent/officer-name"
import { isColleague } from "@novaclaw/core/agent"


const SEEDED = ["xenia", "daedalus", "myron", "researcher"] as const

const declared = (id: string) => `name: "${id.charAt(0).toUpperCase()}${id.slice(1)}"`

const SEED_SOURCE = fs.readFileSync(path.join(import.meta.dir, "..", "src", "agent-config-seed.ts"), "utf8")

describe("the colleagues that ship", () => {
  test("🔴 their names come from the SAME pool a hire draws from", () => {
    for (const id of SEEDED.filter((id) => id !== "researcher")) expect(OfficerName.POOL).toContain(id)
    expect(SEEDED).toContain("researcher")
  })

  test("🔴 each is a COLLEAGUE, not machinery", () => {
    for (const id of SEEDED) expect(isColleague({ id, mode: "primary" })).toBe(true)
  })

  test("🔴 none is a BUILT-IN — a plugin agent cannot be retired, and these must be", () => {
    const plugin = fs.readFileSync(path.join(import.meta.dir, "..", "src", "plugin", "agent.ts"), "utf8")
    for (const id of SEEDED) expect(plugin).not.toContain(`"${id}"`)
    const seed = fs.readFileSync(path.join(import.meta.dir, "..", "src", "agent-config-seed.ts"), "utf8")
    for (const id of SEEDED) expect(seed).toContain(declared(id))
  })

  test("⚠️ none of them is PROTECTED — they are the user's to rewrite or retire", () => {
    for (const id of SEEDED) expect(AgentV2.isProtected(id)).toBe(false)
    expect(AgentV2.isProtected(AgentV2.NOVA_ID)).toBe(true)
  })

  test("⚠️ none collides with a posture, a sub-agent or the governing id", () => {
    for (const id of SEEDED) {
      expect(AgentV2.POSTURE_IDS.has(id)).toBe(false)
      expect(id).not.toBe(AgentV2.NOVA_ID)
      expect(["general", "explore", "compaction"]).not.toContain(id)
    }
  })

  test("they are distinct — three colleagues, not one name three times", () => {
    expect(new Set(SEEDED).size).toBe(SEEDED.length)
  })

  test("🔴 each carries a job title, and a description that is not its own name back", () => {
    const literalsEnd = SEED_SOURCE.indexOf("export const seedFromDirectory")
    expect(literalsEnd).toBeGreaterThan(0)
    for (const id of SEEDED) {
      const start = SEED_SOURCE.indexOf(declared(id))
      expect(start, `${id} is not declared in the seed`).toBeGreaterThan(0)
      const next = SEED_SOURCE.indexOf('name: "', start + 1)
      const scoped = SEED_SOURCE.slice(start, next === -1 || next > literalsEnd ? literalsEnd : next)
      expect(scoped, `${id} has no job title`).toMatch(/title: "[^"]+"/)
      expect(scoped, `${id} says nothing about what it owns`).toMatch(/owns: "[^"]+"/)
      expect(scoped, `${id} restates its name and title in the description`).not.toContain("${officer.name}")
    }
  })
})

describe("the companion is a chat", () => {
  test("🔴 Xenia ships as a Chat officer, with no memory", () => {
    const xenia = SEED_SOURCE.slice(SEED_SOURCE.indexOf(declared("xenia")), SEED_SOURCE.indexOf(declared("daedalus")))
    expect(xenia).toContain('kind: "chat"')
    expect(xenia, "the seed writes the retired chat flag instead of the kind").not.toContain("shortChat")
    expect(xenia).not.toContain("brief:")
    expect(xenia).not.toContain("personality:")
  })

  test("the WORKING colleagues are untouched — this stance is Xenia's alone", () => {
    const literalsEnd = SEED_SOURCE.indexOf("export const seedFromDirectory")
    const rest = SEED_SOURCE.slice(SEED_SOURCE.indexOf(declared("daedalus")), literalsEnd)
    expect(literalsEnd).toBeGreaterThan(0)
    expect(rest).not.toContain("shortChat")
  })

  test("the seed writes no memory stance — there is no memory to give", () => {
    expect(SEED_SOURCE).not.toContain("memory:")
  })

  test("the brief does not instruct a move the permission floor denies", () => {
    const xenia = SEED_SOURCE.slice(SEED_SOURCE.indexOf('name: "Xenia"'), SEED_SOURCE.indexOf('id: "daedalus"'))
    expect(xenia).not.toContain("hand it over")
  })

  test("an absent brief stays absent; a present one gets the working style PREPENDED", () => {
    expect(SEED_SOURCE).toContain("...(officer.brief === undefined")
    expect(SEED_SOURCE).toContain("OfficerPrompt.DEFAULT_OFFICER_PROMPT}\\n\\n${officer.brief}")
  })
})
