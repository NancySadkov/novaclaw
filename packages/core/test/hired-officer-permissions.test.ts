import { describe, expect } from "bun:test"
import { Effect, Schema } from "effect"
import { Scratch } from "@novaclaw/core/scratch"
import { AgentV2 } from "@novaclaw/core/agent"
import type { ConfigAgent } from "@novaclaw/core/config/agent"
import { ConfigAgent as ConfigAgentSchema } from "@novaclaw/core/config/agent"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { Config } from "@novaclaw/core/config"
import { ConfigAgentPlugin } from "@novaclaw/core/config/plugin/agent"
import { FSUtil } from "@novaclaw/core/fs-util"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { Location } from "@novaclaw/core/location"
import { PermissionV2 } from "@novaclaw/core/permission"
import { AgentPlugin } from "@novaclaw/core/plugin/agent"
import { AbsolutePath } from "@novaclaw/core/schema"
import { EFFECTIVE_CONFIG_DEFAULTS, MODE_RULES } from "@novaclaw/core/session/config-resolve"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"
import { agentHost, host } from "./plugin/host"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([AgentV2.node, FSUtil.node])))

const memoryStore = () => {
  const layers = new Map<string, ConfigAgent.Info[]>()
  let defaultAgent: string | undefined
  return AgentConfigStore.Service.of({
    agents: () => Effect.sync(() => Object.fromEntries(layers)),
    configured: () => Effect.sync(() => Object.fromEntries(layers)),
    setLayers: (name, next) => Effect.sync(() => void layers.set(name, [...next])),
    removeAgent: (name) => Effect.sync(() => void layers.delete(name)),
    getDefault: () => Effect.sync(() => defaultAgent),
    setDefault: (name) => Effect.sync(() => void (defaultAgent = name)),
    clearDefault: () => Effect.sync(() => void (defaultAgent = undefined)),
    setDefaultIfEmpty: (name) => Effect.sync(() => void (defaultAgent ??= name)),
    isEmpty: () => Effect.sync(() => layers.size === 0),
  })
}

const at = Location.Service.of(location({ directory: AbsolutePath.make("/project") }))

const rosterWith = (fragment: Record<string, unknown>) =>
  Effect.gen(function* () {
    const agent = yield* AgentV2.Service
    yield* AgentPlugin.Plugin.effect(host({ agent: agentHost(agent) })).pipe(
      Effect.provideService(Location.Service, at),
    )
    const store = memoryStore()
    yield* store.setLayers("theron", [Schema.decodeUnknownSync(ConfigAgentSchema.Info)(fragment)])
    yield* ConfigAgentPlugin.Plugin.effect(host({ agent: agentHost(agent) })).pipe(
      Effect.provideService(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]) })),
      Effect.provideService(AgentConfigStore.Service, store),
    )
    return new Map((yield* agent.all()).map((item) => [String(item.id), item.permissions as PermissionV2.Ruleset]))
  })

const effectFor = (rules: PermissionV2.Ruleset, action: string, resource = "src/x.ts") =>
  PermissionV2.evaluate(action, resource, [...rules, ...MODE_RULES[EFFECTIVE_CONFIG_DEFAULTS.permissionMode]]).effect

describe("a colleague the user hired", () => {
  it.effect("stands on the SAME floor as a built-in, action for action", () =>
    Effect.gen(function* () {
      const roster = yield* rosterWith({ name: "Theron", mode: "primary" })
      const hired = roster.get("theron")!
      const builtin = AgentPlugin.floor({ scratchDirs: AgentPlugin.SCRATCH_DIRS, officer: false })
      for (const action of [
        "read",
        "explore",
        "todowrite",
        "resource_status",
        "webfetch",
        "js",
        "kb",
        "external_directory_write",
        "colleague",
      ])
        expect({ action, hired: effectFor(hired, action) }).toEqual({ action, hired: effectFor(builtin, action) })
    }),
  )

  it.effect("can address its PEERS — that is what makes them colleagues", () =>
    Effect.gen(function* () {
      const roster = yield* rosterWith({ name: "Theron", mode: "primary" })
      expect(effectFor(roster.get("theron")!, "colleague")).toBe("allow")
    }),
  )

  it.effect("keeps its OWN workspace, even when assigned to a project", () =>
    Effect.gen(function* () {
      const roster = yield* rosterWith({ name: "Theron", mode: "primary", directory: "D:/books" })
      const hired = roster.get("theron")!
      const mine = `${Scratch.forAgent("theron").replaceAll(String.fromCharCode(92), "/")}/notes.md`
      expect(effectFor(hired, "external_directory_write", mine)).toBe("allow")
      expect(effectFor(hired, "external_directory_read", mine)).toBe("allow")
    }),
  )

  it.effect("…and NOT into another colleague's workspace", () =>
    Effect.gen(function* () {
      const roster = yield* rosterWith({ name: "Theron", mode: "primary", directory: "D:/books" })
      const theirs = `${Scratch.forAgent("aris").replaceAll(String.fromCharCode(92), "/")}/notes.md`
      expect(effectFor(roster.get("theron")!, "external_directory_write", theirs)).not.toBe("allow")
    }),
  )

  it.effect("gets the officer floor's standing grants — colleague, and Computer Use", () =>
    Effect.gen(function* () {
      const roster = yield* rosterWith({ name: "Theron", mode: "primary" })
      const hired = roster.get("theron")!
      expect(effectFor(hired, "colleague", "*")).toBe("allow")
      expect(effectFor(hired, "computer", "*")).toBe("allow")
    }),
  )

  it.effect("a config-defined SUB-agent gets the non-officer floor — no officer-only grants", () =>
    Effect.gen(function* () {
      const roster = yield* rosterWith({ name: "Runner", mode: "subagent" })
      const staff = roster.get("theron")!
      expect(effectFor(staff, "computer", "*")).toBe("ask")
      expect(effectFor(staff, "colleague", "*")).toBe("allow")
    }),
  )

  it.effect("is still bound by the floor's refusals", () =>
    Effect.gen(function* () {
      const roster = yield* rosterWith({ name: "Theron", mode: "primary" })
      expect(effectFor(roster.get("theron")!, "plan_enter")).toBe("deny")
      expect(effectFor(roster.get("theron")!, "question")).toBe("ask")
      expect(effectFor(roster.get("theron")!, "question")).not.toBe("allow")
      expect(PermissionV2.catchAllAllowRules(roster.get("theron")!)).toEqual([])
    }),
  )

  it.effect("🔴 nameless STAFF can message their superior — the floor no longer withholds `colleague`", () =>
    Effect.gen(function* () {
      const roster = yield* rosterWith({ name: "Helper", mode: "subagent" })
      const staff = roster.get("theron")!
      expect(effectFor(staff, "read")).toBe("allow")
      expect(effectFor(staff, "colleague")).toBe("allow")
      expect(AgentV2.mayStaff("theron")).toBe(false)
    }),
  )

  it.effect("an explicit rule in the fragment still beats the floor", () =>
    Effect.gen(function* () {
      const roster = yield* rosterWith({
        name: "Theron",
        mode: "primary",
        permissions: [{ action: "read", resource: "*", effect: "deny" }],
      })
      expect(effectFor(roster.get("theron")!, "read")).toBe("deny")
    }),
  )

  it.effect("MEASURED, not assumed: the session MODE still outranks an agent's own rule", () =>
    Effect.gen(function* () {
      const roster = yield* rosterWith({
        name: "Theron",
        mode: "primary",
        permissions: [{ action: "bash", resource: "*", effect: "deny" }],
      })
      const rules = roster.get("theron")!
      expect(PermissionV2.evaluate("bash", "ls", rules).effect).toBe("deny")
      expect(effectFor(rules, "bash")).toBe("allow")
    }),
  )
})
