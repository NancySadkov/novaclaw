import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import nodePath from "node:path"
import { Effect } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { ConfigPermission } from "@novaclaw/core/config/permission"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { Global } from "@novaclaw/core/global"
import { Location } from "@novaclaw/core/location"
import { PermissionV2 } from "@novaclaw/core/permission"
import { AgentPlugin } from "@novaclaw/core/plugin/agent"
import { AbsolutePath } from "@novaclaw/core/schema"
import { EFFECTIVE_CONFIG_DEFAULTS, MODE_RULES } from "@novaclaw/core/session/config-resolve"
import { Wildcard } from "@novaclaw/core/util/wildcard"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"
import { agentHost, host } from "./plugin/host"
import { stripComments } from "./lib/source-scan"


const it = testEffect(AppNodeBuilder.build(AgentV2.node))

const builtinAgents = Effect.gen(function* () {
  const agent = yield* AgentV2.Service
  yield* AgentPlugin.Plugin.effect(host({ agent: agentHost(agent) })).pipe(
    Effect.provideService(
      Location.Service,
      Location.Service.of(location({ directory: AbsolutePath.make("/project") })),
    ),
  )
  return new Map(
    (yield* agent.all())
      .filter((item) => !AgentV2.isHuman(item))
      .map((item) => [String(item.id), item.permissions as PermissionV2.Ruleset]),
  )
})

const effectFor = (agentRules: PermissionV2.Ruleset, action: string, resource = "src/x.ts") =>
  PermissionV2.evaluate(action, resource, [
    { action: "external_directory_read", resource: "*", effect: "allow" },
    ...agentRules,
    ...MODE_RULES[EFFECTIVE_CONFIG_DEFAULTS.permissionMode],
  ]).effect

const theFloor: PermissionV2.Ruleset = AgentPlugin.floor({
  scratchDirs: AgentPlugin.SCRATCH_DIRS,
  officer: false,
})

const nonOfficerBuiltIns = (agents: ReadonlyMap<string, PermissionV2.Ruleset>) =>
  [...agents.keys()].filter((id) => id !== String(AgentV2.NOVA_ID)).sort()

describe("the authored permission dict stays an open namespace", () => {
  test("an action no named key mentions is accepted and lowers to a rule, in authored order", () => {
    const authored: ConfigPermission.Info = {
      explore: "deny",
      my_deploy_tool: "ask",
      mcp_tracker_create_issue: { "*": "deny" },
      glob: "deny",
    }
    expect(ConfigPermission.ruleset(authored)).toEqual([
      { action: "explore", resource: "*", effect: "deny" },
      { action: "my_deploy_tool", resource: "*", effect: "ask" },
      { action: "mcp_tracker_create_issue", resource: "*", effect: "deny" },
      { action: "glob", resource: "*", effect: "deny" },
    ])
  })
})

describe("AMBIENT_SAFE_BASELINE — the compiled floor (B4c)", () => {
  test("membership is an explicit ledger — changing it is an edit here, never a side effect", () => {
    expect(PermissionV2.AMBIENT_SAFE_BASELINE.map((rule) => rule.action)).toEqual([
      "read",
      "explore",
      "todowrite",
      "resource_status",
      "webfetch",
      "js",
      "websearch",
    ])
    expect(PermissionV2.AMBIENT_SAFE_BASELINE.every((rule) => rule.resource === "*" && rule.effect === "allow")).toBe(
      true,
    )
    expect(PermissionV2.catchAllAllowRules(PermissionV2.AMBIENT_SAFE_BASELINE)).toEqual([])
  })

  test("NEGATIVE CONTROL: `catchAllAllowRules` actually recognises the shape it is hunting", () => {
    const withCatchAll: PermissionV2.Ruleset = [
      ...PermissionV2.AMBIENT_SAFE_BASELINE,
      { action: "*", resource: "*", effect: "allow" },
    ]
    expect(PermissionV2.catchAllAllowRules(withCatchAll)).toEqual([{ action: "*", resource: "*", effect: "allow" }])
    expect(
      PermissionV2.catchAllAllowRules([
        { action: "*", resource: "*", effect: "deny" },
        { action: "*", resource: "*", effect: "ask" },
        { action: "*", resource: "src/*", effect: "allow" },
      ]),
    ).toEqual([])
  })
})

describe("the built-in agents the plugin actually builds", () => {
  it.effect("NO built-in agent's ruleset contains a catch-all allow", () =>
    Effect.gen(function* () {
      const agents = yield* builtinAgents
      expect([...agents.keys()].sort()).toEqual(["nova"])
      for (const [id, rules] of agents) {
        expect({ id, catchAll: PermissionV2.catchAllAllowRules(rules) }).toEqual({ id, catchAll: [] })
      }
    }),
  )

  it.effect("a real built-in RECEIVES the floor, so the tests above evaluate what agents run", () =>
    Effect.gen(function* () {
      const agents = yield* builtinAgents
      const key = (rule: PermissionV2.Ruleset[number]) => JSON.stringify([rule.action, rule.resource, rule.effect])
      expect(agents.size, "no built-in agents to check — this would pass vacuously").toBeGreaterThan(0)
      for (const [id, rules] of agents) {
        expect(rules, `${id} is not a built-in`).toBeDefined()
        expect(theFloor.length, "the floor emptied — the subset check below would pass vacuously").toBeGreaterThan(0)
        const held = new Set((rules ?? []).map(key))
        for (const rule of theFloor)
          expect(held.has(key(rule)), `${id} is missing floor rule ${JSON.stringify(rule)}`).toBe(true)
      }
    }),
  )

  it.effect("the ambient-safe floor is present and effective on the default agent", () =>
    Effect.gen(function* () {
      for (const action of ["read", "explore", "todowrite", "resource_status"])
        expect(effectFor(theFloor, action)).toBe("allow")
      expect(effectFor(theFloor, "read", "packages/core/.env")).toBe("allow")
      expect(effectFor(theFloor, "read", ".env.local")).toBe("allow")
      expect(effectFor(theFloor, "read", ".env.example")).toBe("allow")
    }),
  )

  it.effect("`colleague` is on every built-in's horizon — the staffing rule moved INTO the tool", () =>
    Effect.gen(function* () {
      const agents = yield* builtinAgents
      const others = nonOfficerBuiltIns(agents)
      for (const id of others) {
        const sandboxed = (agents.get(id) ?? []).some((rule) => rule.action === "*" && rule.effect === "deny")
        expect({ id, sandboxed, effect: effectFor(agents.get(id)!, "colleague") }).toEqual({
          id,
          sandboxed,
          effect: sandboxed ? "deny" : "allow",
        })
      }
      expect(effectFor(agents.get("nova")!, "colleague")).toBe("allow")
      if (others.length === 0)
        expect([...agents.keys()].sort(), "a non-officer built-in joined the roster — un-vacuum the pair above").toEqual([
          "nova",
        ])
      else
        expect(
          others.filter((id) =>
            (agents.get(id) ?? []).some((rule) => rule.action === "*" && rule.effect === "deny"),
          ).length,
          "no non-officer built-in is sandboxed any more",
        ).toBeGreaterThan(0)
      expect(AgentV2.mayStaff(AgentV2.NOVA_ID)).toBe(true)
      expect(AgentV2.mayStaff("theron")).toBe(false)
    }),
  )

  it.effect("no agent floor grants the retired anonymous-worker gates — `spawn` and `kill` are gone", () =>
    Effect.gen(function* () {
      const agents = yield* builtinAgents
      expect(effectFor(agents.get("nova")!, "spawn", "inherit")).not.toBe("allow")
      expect(effectFor(agents.get("nova")!, "kill", "*")).not.toBe("allow")
      for (const id of nonOfficerBuiltIns(agents))
        expect(effectFor(agents.get(id)!, "spawn", "inherit"), `${id} may staff itself`).not.toBe("allow")
      expect(effectFor(theFloor, "spawn", "inherit")).toBe("ask")
    }),
  )

  it.effect("a DEFAULT install is unchanged for the mutation/exec cluster — the mode grants it now", () =>
    Effect.gen(function* () {
      for (const action of ["edit", "write", "create", "trash", "bash"])
        expect(effectFor(theFloor, action)).toBe("allow")
      const under = (mode: keyof typeof MODE_RULES, action: string) =>
        PermissionV2.evaluate(action, "src/x.ts", [...theFloor, ...MODE_RULES[mode]]).effect
      expect(under("plan", "edit")).toBe("deny")
      expect(under("ask", "edit")).toBe("ask")
    }),
  )

  it.effect("every gate the catch-all used to grant itself now ASKS on the default agent", () =>
    Effect.gen(function* () {
      const wasSilentlyAllowed = [
        "spawn",
        "kb",
        "skill",
        "revert",
        "provision",
        "define_tool",
        "register-app",
        "messenger.send",
        "messenger.connect",
        "messenger.moderate",
        "mcp_tracker_create_issue",
        "my_deploy_tool",
      ]
      for (const action of wasSilentlyAllowed)
        expect({ action, effect: effectFor(theFloor, action) }).toEqual({
          action,
          effect: "ask",
        })
    }),
  )

  it.effect("web fetch, web search and inline JavaScript are available by default", () =>
    Effect.gen(function* () {
      expect(effectFor(theFloor, "webfetch", "https://example.com/")).toBe("allow")
      expect(effectFor(theFloor, "js", "1 + 1")).toBe("allow")
      expect(effectFor(theFloor, "websearch", "price of gold")).toBe("allow")
    }),
  )

  it.effect("NEGATIVE CONTROL: put the catch-all back and those gates silently allow again", () =>
    Effect.gen(function* () {
      const preB4c: PermissionV2.Ruleset = [{ action: "*", resource: "*", effect: "allow" }, ...theFloor]
      for (const action of ["js", "spawn", "skill", "webfetch", "define_tool", "messenger.send", "my_deploy_tool"])
        expect({ action, effect: effectFor(preB4c, action) }).toEqual({ action, effect: "allow" })
      expect(PermissionV2.catchAllAllowRules(preB4c)).toHaveLength(1)
    }),
  )

  it.effect("a mode overlay is now a BOUNDARY for the ad-hoc tool it can never name", () =>
    Effect.gen(function* () {
      for (const mode of ["plan", "ask", "surgical", "bypass"] as const)
        expect({
          mode,
          effect: PermissionV2.evaluate("my_deploy_tool", "anything", [...theFloor, ...MODE_RULES[mode]]).effect,
        }).toEqual({ mode, effect: "ask" })
      expect(PermissionV2.evaluate("my_deploy_tool", "anything", [...theFloor, ...MODE_RULES.yolo]).effect).toBe("ask")
    }),
  )

  it.effect("an agent's own DENY still outranks the floor's allow (order was not disturbed)", () =>
    Effect.gen(function* () {
      const agents = yield* builtinAgents
      const narrowed = PermissionV2.merge(theFloor, [{ action: "read", resource: "secret.txt", effect: "deny" }])
      expect(effectFor(narrowed, "read", "secret.txt")).toBe("deny")
      expect(effectFor(theFloor, "read", "secret.txt")).toBe("allow")
      expect(effectFor(agents.get("nova")!, "read", "secret.txt")).toBe("allow")
    }),
  )
})

describe("the built-in floor's scratch dirs are writable, and nothing else is", () => {
  const outside = "/somewhere/else/x.ts"

  it.effect("both scratch dirs allow external read AND write", () =>
    Effect.gen(function* () {
      const agents = yield* builtinAgents
      expect(AgentPlugin.SCRATCH_DIRS.length, "the scratch list emptied — the loop below would pass vacuously").toBe(2)
      for (const dir of AgentPlugin.SCRATCH_DIRS) {
        const resource = dir.replace(/\*$/, "probe.txt")
        expect(effectFor(theFloor, "external_directory_read", resource), `read ${resource}`).toBe("allow")
        expect(effectFor(theFloor, "external_directory_write", resource), `write ${resource}`).toBe("allow")
      }
    }),
  )

  it.effect("an arbitrary outside path is readable but NOT writable — 1I's classed access", () =>
    Effect.gen(function* () {
      const agents = yield* builtinAgents
      expect(effectFor(theFloor, "external_directory_read", outside)).toBe("allow")
      expect(effectFor(theFloor, "external_directory_write", outside)).not.toBe("allow")
    }),
  )

  it.effect("a skill or reference directory is NOT writable — it is instruction, not scratch", () =>
    Effect.gen(function* () {
      const agents = yield* builtinAgents
      const dirs = ["skill", "skills", "reference"].map((name) =>
        nodePath.join(Global.Path.config, name, "note.md").replaceAll("\\", "/"),
      )
      for (const resource of dirs) {
        expect(effectFor(theFloor, "external_directory_read", resource), `read ${resource}`).toBe("allow")
        expect(effectFor(theFloor, "external_directory_write", resource), `write ${resource}`).not.toBe("allow")
      }
    }),
  )

  it.effect("NEGATIVE CONTROL: the unsuffixed action grants nothing, which is why the key was retired", () =>
    Effect.gen(function* () {
      const agents = yield* builtinAgents
      const scratch = AgentPlugin.SCRATCH_DIRS[0]!.replace(/\*$/, "probe.txt")
      expect(effectFor(theFloor, "external_directory", scratch)).not.toBe("allow")
    }),
  )
})

describe("glob and grep still assert `explore`, and still remap their horizon onto it", () => {
  const read = (file: string) =>
    stripComments(fs.readFileSync(nodePath.join(import.meta.dir, "..", "src", "tool", file), "utf8"))

  const ASSERTS_EXPLORE = /action:\s*"explore"/
  const REMAPS = /Tool\.withPermission\(/

  test.each([
    ["glob.ts", "glob"],
    ["grep.ts", "grep"],
  ])("%s asserts `explore`, registers as `%s`, and remaps onto `explore`", (file, name) => {
    const source = read(file)
    expect(source).toMatch(ASSERTS_EXPLORE)
    expect(source).toMatch(new RegExp(`export const name = "${name}"`))
    expect(source).toMatch(REMAPS)
    expect(source.match(/withPermission\(/g)).toHaveLength(1)
  })

  test("NEGATIVE CONTROL: both readers bite on a file that stopped doing it", () => {
    const renamed = `export const name = "glob"\nyield* permission.assert({ action: "glob", resources: [p] })\n`
    expect(renamed).not.toMatch(ASSERTS_EXPLORE)
    expect(renamed).not.toMatch(REMAPS)
    expect(stripComments(`// 1I: glob + grep share the action: "explore" grant class\n`)).not.toMatch(ASSERTS_EXPLORE)
    expect(stripComments(`// the only withPermission( remap in the tree is apply_patch\n`)).not.toMatch(REMAPS)
  })
})
