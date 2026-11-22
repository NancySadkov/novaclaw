import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Location } from "@novaclaw/core/location"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentPlugin } from "@novaclaw/core/plugin/agent"
import { ColleagueTool } from "@novaclaw/core/tool/colleague"
import { AbsolutePath } from "@novaclaw/core/schema"
import { location } from "./fixture/location"
import { agentHost, host } from "./plugin/host"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([AgentV2.node])))

describe("the catalogue as a model reads it", () => {
  it.effect("lists colleagues plainly, and lists no machinery", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      yield* AgentPlugin.Plugin.effect(host({ agent: agentHost(agent) })).pipe(
        Effect.provideService(
          Location.Service,
          Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
        ),
      )
      const roster = yield* agent.all()
      const listing = ColleagueTool.formatRoster(
        ColleagueTool.addressable(roster, AgentV2.ID.make("plan")),
        AgentV2.ID.make("plan"),
      )
      console.log(`CATALOGUE:\n${listing}`)

      expect(listing).toMatch(/^.+ - Instance operator\nNova - Chief Executive$/)
      expect(listing).not.toContain("owner -")
      expect(listing).not.toContain("The default agent")
      expect(listing).not.toContain("Plan mode")
      expect(listing).not.toContain("—")
      expect(listing).not.toContain(" · ")
    }),
  )

  it.effect("every agent the instance ships is classified, and the answer is visible", () =>
    Effect.gen(function* () {
      const agent = yield* AgentV2.Service
      yield* AgentPlugin.Plugin.effect(host({ agent: agentHost(agent) })).pipe(
        Effect.provideService(
          Location.Service,
          Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
        ),
      )
      const rows = (yield* agent.all()).map((item) => {
        const id = String(item.id)
        const why = !AgentV2.POSTURE_IDS.has(id)
          ? item.hidden
            ? "hidden service agent"
            : item.mode === "subagent"
              ? "staff"
              : "COLLEAGUE"
          : "posture (not a colleague)"
        return `${id.padEnd(12)} ${why}`
      })
      console.log(`AGENTS:\n${rows.join("\n")}`)

      expect(
        ColleagueTool.addressable(yield* agent.all(), AgentV2.ID.make("plan")).map((a) => String(a.id)),
      ).toEqual(["owner", AgentV2.NOVA_ID])
    }),
  )
})
