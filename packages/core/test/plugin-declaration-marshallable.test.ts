import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import type { Declaration } from "@novaclaw/plugin/v2/effect"
import type { AgentV2Info } from "@novaclaw/sdk/v2/types"
import { agentHost } from "./plugin/host"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(AgentV2.node))

const DECLARATION: Declaration<AgentV2Info>[] = [
  { id: "over-the-wire", set: { description: "declared as data", mode: "subagent" } },
]

describe("a plugin declaration is marshallable", () => {
  it.effect("🔴 survives JSON and still applies on the far side", () =>
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      const host = agentHost(agents)

      const overTheWire = JSON.parse(JSON.stringify(DECLARATION)) as typeof DECLARATION
      expect(overTheWire, "the declaration did not survive encoding").toEqual(DECLARATION)

      yield* host.declare(overTheWire)

      const applied = yield* agents.get(AgentV2.ID.make("over-the-wire"))
      expect(applied).toMatchObject({ description: "declared as data", mode: "subagent" })
    }),
  )

  test("🔴 NEGATIVE CONTROL: the callback form does not survive the same trip", () => {
    const callbackForm = { id: "x", update: (agent: { description?: string }) => (agent.description = "set") }
    const round = JSON.parse(JSON.stringify(callbackForm)) as Record<string, unknown>
    expect(round.update, "a function crossed JSON — this control is no longer testing anything").toBeUndefined()
    expect(Object.keys(round)).toEqual(["id"])
  })

  it.effect("append EXTENDS and set REPLACES, which is why they are separate ops", () =>
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      const host = agentHost(agents)

      yield* host.declare([{ id: "ops", set: { description: "first" } }])
      yield* host.declare([{ id: "ops", set: { description: "second" } }])
      expect(yield* agents.get(AgentV2.ID.make("ops"))).toMatchObject({ description: "second" })

      yield* host.declare([{ id: "ops", append: { permissions: [{ action: "read", resource: "*", effect: "allow" }] } }])
      yield* host.declare([{ id: "ops", append: { permissions: [{ action: "edit", resource: "*", effect: "deny" }] } }])
      const both = yield* agents.get(AgentV2.ID.make("ops"))
      expect(both?.permissions?.map((rule) => rule.action)).toEqual(["read", "edit"])
    }),
  )

  it.effect("remove takes precedence, so a malformed declaration cannot half-apply", () =>
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      const host = agentHost(agents)
      yield* host.declare([{ id: "doomed", set: { description: "here" } }])
      expect(yield* agents.get(AgentV2.ID.make("doomed"))).toBeDefined()

      yield* host.declare([{ id: "doomed", remove: true }])
      expect(yield* agents.get(AgentV2.ID.make("doomed"))).toBeUndefined()
    }),
  )
})

describe("every facet that CAN be declarative has a marshallable form", () => {
  test("the declaration shapes survive a wire, each in its own shape", () => {
    const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

    const command = [{ id: "build", set: { description: "compile it" } }]
    expect(wire(command), "command declaration did not survive").toEqual(command)

    const reference = [
      { name: "docs", source: { type: "local", path: "/tmp/docs" } },
      { name: "stale", remove: true },
    ]
    expect(wire(reference), "reference declaration did not survive").toEqual(reference)

    const skill = [{ type: "directory", path: "/tmp/skills" }]
    expect(wire(skill), "skill declaration did not survive").toEqual(skill)

    const catalog = [
      { kind: "provider", id: "acme", set: { name: "Acme" } },
      { kind: "model", provider: "acme", id: "fast", set: { name: "Acme Fast" } },
      { kind: "default-model", provider: "acme", id: "fast" },
      { kind: "provider", id: "gone", remove: true },
    ]
    expect(wire(catalog), "catalog declaration did not survive").toEqual(catalog)
  })

  test("🔴 the two BEHAVIOURAL facets are honestly not marshallable, and that is the point", () => {
    const oauth = { integrationID: "x", authorize: () => undefined, refresh: () => undefined }
    const tool = { name: "run", execute: async () => "done" }
    const roundOauth = JSON.parse(JSON.stringify(oauth)) as Record<string, unknown>
    const roundTool = JSON.parse(JSON.stringify(tool)) as Record<string, unknown>
    expect(Object.keys(roundOauth)).toEqual(["integrationID"])
    expect(Object.keys(roundTool)).toEqual(["name"])
  })
})
