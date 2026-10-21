import { describe, expect, test } from "bun:test"
import { Agent } from "@/agent/agent"
import { AgentV2 } from "@novaclaw/core/agent"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"

describe("Agent.fromV2", () => {
  test("projects a plugin-registered V2 agent onto the V1 wire shape", () => {
    const v2: AgentV2.Info = {
      id: AgentV2.ID.make("reviewer"),
      mode: "subagent",
      hidden: false,
      description: "Reviews code",
      system: "You are a reviewer.",
      color: "accent",
      steps: 42,
      model: {
        id: ModelV2.ID.make("qwen3.6-35b"),
        providerID: ProviderV2.ID.make("dgx-spark"),
        variant: ModelV2.VariantID.make("high"),
      },
      permissions: [{ action: "bash", resource: "*", effect: "ask" }],
    }

    const v1 = Agent.fromV2(v2)

    expect(v1.name).toBe("reviewer")
    expect(v1.mode).toBe("subagent")
    expect(v1.native).toBeUndefined()
    expect(v1.hidden).toBe(false)
    expect(v1.description).toBe("Reviews code")
    expect(v1.prompt).toBe("You are a reviewer.")
    expect(v1.color).toBe("accent")
    expect(v1.steps).toBe(42)
    expect(v1.options).toEqual({})
    expect(`${v1.model?.modelID}`).toBe("qwen3.6-35b")
    expect(`${v1.model?.providerID}`).toBe("dgx-spark")
    expect(v1.variant).toBe("high")
    expect(v1.permission).toEqual([{ permission: "bash", pattern: "*", action: "ask" }])
  })

  test("marks built-in ids native and tolerates a minimal agent", () => {
    const build = Agent.fromV2(AgentV2.Info.empty(AgentV2.ID.make("build")))
    expect(build.name).toBe("build")
    expect(build.native).toBeUndefined()
    expect(build.mode).toBe("all")
    expect(build.permission).toEqual([])
    expect(build.model).toBeUndefined()
    expect(build.prompt).toBeUndefined()
    expect(build.options).toEqual({})
  })
})
