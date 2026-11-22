import { expect, test, describe } from "bun:test"
import { readFileSync } from "fs"
import { join } from "path"
import { Option, Schema } from "effect"
import { ConfigAgent } from "@novaclaw/core/config/agent"


const decodeAgent = Schema.decodeUnknownOption(ConfigAgent.Info)
const DECODE_OPTS = { errors: "all", propertyOrder: "original" } as const

const CLI_PATH = join(import.meta.dir, "../../novaclaw/src/cli/cmd/agent.ts")
const CLI_SOURCE = readFileSync(CLI_PATH, "utf8")


describe("markdown-agent frontmatter: what the decoder REALLY does", () => {
  test("an unknown frontmatter key is DROPPED, and the agent still loads", () => {
    const decoded = decodeAgent({ description: "d", system: "body", totally_bogus_key: 1 }, DECODE_OPTS)
    expect(Option.isSome(decoded)).toBe(true)
    expect(Object.keys(Option.getOrThrow(decoded))).not.toContain("totally_bogus_key")
  })

  test("an agent file that still carries permission rules decodes, and loses them entirely", () => {
    const decoded = decodeAgent(
      {
        description: "d",
        mode: "subagent",
        permission: { glob: "deny", grep: "deny" },
        permissions: [{ action: "bash", resource: "*", effect: "deny" }],
        system: "body",
      },
      DECODE_OPTS,
    )
    expect(Option.isSome(decoded)).toBe(true)
    const agent = Option.getOrThrow(decoded) as Record<string, unknown>
    expect(agent["permission"]).toBeUndefined()
    expect(agent["permissions"]).toBeUndefined()
    expect(agent["description"]).toBe("d")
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
})
