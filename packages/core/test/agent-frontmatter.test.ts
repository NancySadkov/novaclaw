import { expect, test, describe } from "bun:test"
import { readFileSync } from "fs"
import { join } from "path"
import { Option, Schema } from "effect"
import { ConfigAgent } from "@novaclaw/core/config/agent"


const decodeAgent = Schema.decodeUnknownOption(ConfigAgent.Info)
const DECODE_OPTS = { errors: "all", propertyOrder: "original" } as const

const CLI_PATH = join(import.meta.dir, "../../novaclaw/src/cli/cmd/agent.ts")
const CLI_SOURCE = readFileSync(CLI_PATH, "utf8")

const RETIRED_ACTIONS = ["glob", "grep", "list", "task"]

describe("markdown-agent frontmatter: what the decoder REALLY does", () => {
  test("an unknown frontmatter key is DROPPED, and the agent still loads", () => {
    const decoded = decodeAgent({ description: "d", system: "body", totally_bogus_key: 1 }, DECODE_OPTS)
    expect(Option.isSome(decoded)).toBe(true)
    expect(Object.keys(Option.getOrThrow(decoded))).not.toContain("totally_bogus_key")
  })

  test("the historical CLI shape decodes, and loses its permissions entirely", () => {
    const decoded = decodeAgent(
      { description: "d", mode: "subagent", permission: { glob: "deny", grep: "deny" }, system: "body" },
      DECODE_OPTS,
    )
    expect(Option.isSome(decoded)).toBe(true)
    const agent = Option.getOrThrow(decoded) as Record<string, unknown>
    expect(agent["permission"]).toBeUndefined()
    expect(agent["permissions"]).toBeUndefined()
    expect(agent["description"]).toBe("d")
  })

  test("the canonical `permissions` array survives decode, rules and order intact", () => {
    const permissions = [
      { action: "explore", resource: "*", effect: "deny" as const },
      { action: "bash", resource: "*", effect: "deny" as const },
    ]
    const decoded = decodeAgent({ description: "d", system: "body", permissions }, DECODE_OPTS)
    expect(Option.isSome(decoded)).toBe(true)
    expect(Option.getOrThrow(decoded).permissions).toEqual(permissions)
  })
})

describe("nothing writes agent frontmatter from the CLI any more", () => {
  test("the CLI's agent command writes no frontmatter at all — it only lists", () => {
    expect(CLI_SOURCE.length).toBeGreaterThan(200)
    expect(CLI_SOURCE).toContain("AgentListCommand")

    expect(CLI_SOURCE).not.toContain("frontmatter")
    expect(CLI_SOURCE).not.toContain("AgentCreateCommand")
    expect(CLI_SOURCE).not.toContain("AVAILABLE_PERMISSIONS")
  })

  test("the emitted ruleset round-trips through the real schema with its denies intact", () => {
    const offered = ["bash", "read", "edit", "explore", "webfetch", "todowrite", "websearch", "skill"]
    const selected = ["read", "explore"]
    const permissions = offered
      .filter((action) => !selected.includes(action))
      .map((action) => ({ action, resource: "*", effect: "deny" as const }))

    const decoded = decodeAgent({ description: "d", mode: "subagent", system: "body", permissions }, DECODE_OPTS)
    expect(Option.isSome(decoded)).toBe(true)
    const kept = Option.getOrThrow(decoded).permissions
    expect(kept).toEqual(permissions)
    expect(kept?.map((rule) => rule.action).sort()).toEqual([
      "bash",
      "edit",
      "skill",
      "todowrite",
      "webfetch",
      "websearch",
    ])
    expect(kept?.every((rule) => rule.effect === "deny")).toBe(true)
    expect(permissions.filter((rule) => RETIRED_ACTIONS.includes(rule.action))).toEqual([])
  })
})
