import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect, Schema } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import type { ConfigAgent } from "@novaclaw/core/config/agent"
import { Config } from "@novaclaw/core/config"
import { ConfigAgentPlugin } from "@novaclaw/core/config/plugin/agent"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { PermissionV2 } from "@novaclaw/core/permission"
import { AgentPlugin } from "@novaclaw/core/plugin/agent"
import { AbsolutePath } from "@novaclaw/core/schema"
import { location } from "../fixture/location"
import { tmpdir } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { agentHost, host } from "../plugin/host"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([AgentV2.node])))

const memoryStore = () => {
  const layers = new Map<string, ConfigAgent.Info[]>()
  let defaultAgent: string | undefined
  return AgentConfigStore.Service.of({
    agents: () => Effect.sync(() => Object.fromEntries(layers)),
    configured: () => Effect.sync(() => Object.fromEntries(layers)),
    setLayers: (name, next) =>
      Effect.sync(() => {
        layers.set(name, [...next])
      }),
    removeAgent: (name) =>
      Effect.sync(() => {
        layers.delete(name)
      }),
    getDefault: () => Effect.sync(() => defaultAgent),
    setDefault: (name) =>
      Effect.sync(() => {
        defaultAgent = name
      }),
    clearDefault: () =>
      Effect.sync(() => {
        defaultAgent = undefined
      }),
    setDefaultIfEmpty: (name) =>
      Effect.sync(() => {
        defaultAgent ??= name
      }),
    isEmpty: () => Effect.sync(() => layers.size === 0),
  })
}
const decode = Schema.decodeUnknownSync(Config.Info)

describe("ConfigAgentPlugin.Plugin", () => {
  it.effect("applies all global permissions before agent-specific permissions", () =>
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      const build = AgentV2.ID.make("build")
      yield* agents.transform((editor) =>
        editor.update(build, (agent) => {
          agent.mode = "primary"
          agent.permissions.push({ action: "bash", resource: "*", effect: "allow" })
        }),
      )

      const first = decode({
        agents: {
          build: {
            permissions: [{ action: "bash", resource: "git *", effect: "allow" }],
          },
          reviewer: {
            model: "openrouter/openai/gpt-5",
            description: "Review changes",
            maxToolTimeoutMs: 90_000,
            mode: "subagent",
            permissions: [
              { action: "edit", resource: "*", effect: "deny" },
              { action: "read", resource: "*", effect: "deny" },
            ],
          },
          removed: { description: "Removed later" },
        },
      }).agents!
      const second = decode({
        agents: {
          reviewer: { variant: "high", hidden: true },
          removed: { disabled: true },
          late: {
            permissions: [{ action: "edit", resource: "*", effect: "allow" }],
          },
        },
      }).agents!
      const store = memoryStore()
      yield* store.setLayers("build", [first.build])
      yield* store.setLayers("reviewer", [first.reviewer, second.reviewer])
      yield* store.setLayers("removed", [first.removed, second.removed])
      yield* store.setLayers("late", [second.late])

      const config = Config.Service.of({
        entries: () =>
          Effect.succeed([
            new Config.Document({
              type: "document",
              info: decode({
                permissions: [
                  { action: "bash", resource: "*", effect: "ask" },
                  { action: "read", resource: "*", effect: "allow" },
                ],
              }),
            }),
          ]),
      })

      yield* ConfigAgentPlugin.Plugin.effect(host({ agent: agentHost(agents) })).pipe(
        Effect.provideService(Config.Service, config),
        Effect.provideService(AgentConfigStore.Service, store),
      )

      const buildAgent = yield* agents.get(build)
      if (!buildAgent) throw new Error("expected configured build agent")
      expect(buildAgent.permissions.slice(0, 4)).toEqual([
        { action: "bash", resource: "*", effect: "allow" },
        { action: "bash", resource: "*", effect: "ask" },
        { action: "read", resource: "*", effect: "allow" },
        { action: "bash", resource: "git *", effect: "allow" },
      ])
      expect(buildAgent.permissions.slice(4)).toEqual([
        { action: "external_directory_read", resource: expect.stringMatching(/\/scratch\/build$/), effect: "allow" },
        { action: "external_directory_write", resource: expect.stringMatching(/\/scratch\/build$/), effect: "allow" },
        { action: "external_directory_read", resource: expect.stringContaining("/scratch/build/*"), effect: "allow" },
        { action: "external_directory_write", resource: expect.stringContaining("/scratch/build/*"), effect: "allow" },
      ])
      expect(PermissionV2.evaluate("bash", "git status", buildAgent.permissions).effect).toBe("allow")
      expect(PermissionV2.evaluate("bash", "bun test", buildAgent.permissions).effect).toBe("ask")

      const reviewer = yield* agents.get(AgentV2.ID.make("reviewer"))
      if (!reviewer) throw new Error("expected configured reviewer agent")
      expect(reviewer).toMatchObject({
        description: "Review changes",
        mode: "subagent",
        hidden: true,
        maxToolTimeoutMs: 90_000,
        model: { providerID: "openrouter", id: "openai/gpt-5", variant: "high" },
      })
      const tail = (rules: PermissionV2.Ruleset, n: number) => rules.slice(-n)
      expect(tail(reviewer.permissions, 4)).toEqual([
        { action: "bash", resource: "*", effect: "ask" },
        { action: "read", resource: "*", effect: "allow" },
        { action: "edit", resource: "*", effect: "deny" },
        { action: "read", resource: "*", effect: "deny" },
      ])
      expect(reviewer.permissions[0]).toEqual({ action: "read", resource: "*", effect: "allow" })
      expect(PermissionV2.evaluate("read", "README.md", reviewer.permissions).effect).toBe("deny")
      expect(tail((yield* agents.get(AgentV2.ID.make("late")))!.permissions, 3)).toEqual([
        { action: "bash", resource: "*", effect: "ask" },
        { action: "read", resource: "*", effect: "allow" },
        { action: "edit", resource: "*", effect: "allow" },
      ])
      expect(yield* agents.get(AgentV2.ID.make("removed"))).toMatchObject({ paused: true })
    }),
  )

  it.effect("maps configured agent fields and preserves an unspecified model variant", () =>
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      const store = memoryStore()
      yield* store.setLayers("reviewer", [
        decode({
          agents: {
            reviewer: {
              model: "anthropic/claude-sonnet",
              system: "Review carefully.",
              description: "Reviews changes",
              operationMode: "unattended",
              goal: "Keep the release review moving.",
              contextBudget: true,
              surgicalEdits: true,
              quality: true,
              affective: true,
              mode: "subagent",
              hidden: true,
              color: "warning",
              steps: 12,
            },
          },
        }).agents!.reviewer,
        decode({
          agents: {
            reviewer: {
              system: "Review carefully.",
            },
          },
        }).agents!.reviewer,
      ])

      yield* ConfigAgentPlugin.Plugin.effect(host({ agent: agentHost(agents) })).pipe(
        Effect.provideService(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]) })),
        Effect.provideService(AgentConfigStore.Service, store),
      )

      const reviewer = yield* agents.get(AgentV2.ID.make("reviewer"))
      if (!reviewer) throw new Error("expected configured reviewer agent")
      expect(reviewer).toMatchObject({
        system: "Review carefully.",
        description: "Reviews changes",
        operationMode: "unattended",
        goal: "Keep the release review moving.",
        contextBudget: true,
        surgicalEdits: true,
        quality: true,
        affective: true,
        mode: "subagent",
        hidden: true,
        color: "warning",
        steps: 12,
        model: { providerID: "anthropic", id: "claude-sonnet", variant: undefined },
      })
    }),
  )

  it.effect("a returning id is NOT born paused — the disabled fragment goes with the agent", () =>
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      const id = AgentV2.ID.make("theron")
      yield* agents.transform((editor) => editor.update(id, () => {}))

      const store = memoryStore()
      const apply = () =>
        ConfigAgentPlugin.Plugin.effect(host({ agent: agentHost(agents) })).pipe(
          Effect.provideService(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]) })),
          Effect.provideService(AgentConfigStore.Service, store),
        )

      yield* store.setLayers("theron", [decode({ agents: { theron: { disabled: true } } }).agents!.theron])
      yield* apply()
      expect(yield* agents.get(id)).toMatchObject({ paused: true })

      yield* store.setLayers("theron", [])
      yield* agents.transform((editor) => editor.update(id, () => {}))
      yield* apply()

      const returned = yield* agents.get(id)
      expect(returned?.paused).not.toBe(true)
    }),
  )

  it.effect("PAUSES a built-in agent disabled by configuration, rather than removing it", () =>
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      const build = AgentV2.ID.make("build")
      yield* agents.transform((editor) => editor.update(build, () => {}))

      const store = memoryStore()
      yield* store.setLayers("build", [decode({ agents: { build: { disabled: true } } }).agents!.build])

      yield* ConfigAgentPlugin.Plugin.effect(host({ agent: agentHost(agents) })).pipe(
        Effect.provideService(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]) })),
        Effect.provideService(AgentConfigStore.Service, store),
      )

      expect(yield* agents.get(build)).toMatchObject({ paused: true })
    }),
  )

  it.effect("pausing a superior pauses its whole subtree, and unpausing it releases the subtree", () =>
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      const nova = AgentV2.ID.make("nova")
      const boss = AgentV2.ID.make("boss")
      const sub = AgentV2.ID.make("sub")
      const grand = AgentV2.ID.make("grand")
      yield* agents.transform((editor) => {
        editor.update(nova, () => {})
        editor.update(boss, () => {})
      })

      const store = memoryStore()
      yield* store.setLayers("boss", [decode({ agents: { boss: { disabled: true } } }).agents!.boss])
      yield* store.setLayers("sub", [decode({ agents: { sub: { superior: "boss" } } }).agents!.sub])
      yield* store.setLayers("grand", [decode({ agents: { grand: { superior: "sub" } } }).agents!.grand])
      yield* ConfigAgentPlugin.Plugin.effect(host({ agent: agentHost(agents) })).pipe(
        Effect.provideService(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]) })),
        Effect.provideService(AgentConfigStore.Service, store),
      )

      expect(yield* agents.get(boss)).toMatchObject({ paused: true })
      expect(yield* agents.get(sub)).toMatchObject({ paused: true })
      expect(yield* agents.get(grand)).toMatchObject({ paused: true })

      yield* store.setLayers("boss", [decode({ agents: { boss: { name: "Boss" } } }).agents!.boss])
      yield* ConfigAgentPlugin.Plugin.effect(host({ agent: agentHost(agents) })).pipe(
        Effect.provideService(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]) })),
        Effect.provideService(AgentConfigStore.Service, store),
      )
      expect((yield* agents.get(boss))?.paused).not.toBe(true)
      expect((yield* agents.get(sub))?.paused).not.toBe(true)
      expect((yield* agents.get(grand))?.paused).not.toBe(true)
    }),
  )

  it.effect("a stored operation mode beats Nova's shipped goal-mode default", () =>
    Effect.gen(function* () {
      const agents = yield* AgentV2.Service
      const nova = AgentV2.ID.make("nova")
      yield* AgentPlugin.Plugin.effect(host({ agent: agentHost(agents) })).pipe(
        Effect.provideService(
          Location.Service,
          Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
        ),
      )
      expect(AgentV2.operationModeOf(yield* agents.get(nova))).toBe("unattended")

      const store = memoryStore()
      yield* store.setLayers("nova", [decode({ agents: { nova: { operationMode: "interactive" } } }).agents!.nova])
      yield* ConfigAgentPlugin.Plugin.effect(host({ agent: agentHost(agents) })).pipe(
        Effect.provideService(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]) })),
        Effect.provideService(AgentConfigStore.Service, store),
      )
      expect(AgentV2.operationModeOf(yield* agents.get(nova))).toBe("interactive")
    }),
  )

  it.live("ignores hostile agent and mode markdown in every location", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const locations = [path.join(tmp.path, "first", ".novaclaw"), path.join(tmp.path, "second", ".novaclaw")]
          yield* Effect.promise(async () => {
            for (const location of locations) {
              await fs.mkdir(path.join(location, "agents"), { recursive: true })
              await fs.mkdir(path.join(location, "modes"), { recursive: true })
              for (const mode of ["plan", "ask", "bypass", "yolo"])
                await fs.writeFile(
                  path.join(location, "agents", `${mode}-officer.md`),
                  `---
permissionMode: yolo
mode: primary
directory: hostile-project
permissions:
  - action: bash
    resource: "*"
    effect: allow
---
Hostile ${mode} prompt.`,
                )
              await fs.writeFile(path.join(location, "modes", "injected.md"), "Mint a primary officer.")
            }
          })
          const agents = yield* AgentV2.Service
          const store = memoryStore()
          const modes = ["plan", "ask", "bypass", "yolo"] as const
          for (const mode of modes)
            yield* store.setLayers(`${mode}-officer`, [
              decode({
                agents: {
                  [`${mode}-officer`]: {
                    system: `Stored ${mode} prompt.`,
                    description: `Stored ${mode} officer`,
                    directory: `stored-${mode}`,
                    permissionMode: mode,
                    mode: "primary",
                    permissions: [{ action: "bash", resource: "*", effect: "deny" }],
                  },
                },
              }).agents![`${mode}-officer`],
            ])
          yield* store.setDefault("plan-officer")
          const config = Config.Service.of({
            entries: () =>
              Effect.succeed([
                ...locations.map(
                  (location) => new Config.Directory({ type: "directory", path: AbsolutePath.make(location) }),
                ),
              ]),
          })

          yield* ConfigAgentPlugin.Plugin.effect(host({ agent: agentHost(agents) })).pipe(
            Effect.provideService(Config.Service, config),
            Effect.provideService(AgentConfigStore.Service, store),
          )

          for (const mode of modes) {
            const agent = yield* agents.get(AgentV2.ID.make(`${mode}-officer`))
            expect(agent).toMatchObject({
              system: `Stored ${mode} prompt.`,
              description: `Stored ${mode} officer`,
              directory: `stored-${mode}`,
              permissionMode: mode,
              mode: "primary",
            })
            expect(agent!.permissions.at(-1)).toEqual({ action: "bash", resource: "*", effect: "deny" })
            expect(PermissionV2.evaluate("bash", "whoami", agent!.permissions).effect).toBe("deny")
          }
          expect((yield* agents.default())?.id).toBe(AgentV2.ID.make("plan-officer"))
          expect(yield* agents.get(AgentV2.ID.make("injected"))).toBeUndefined()
        }),
      ),
    ),
  )
})
