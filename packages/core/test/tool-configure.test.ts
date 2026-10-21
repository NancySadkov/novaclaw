import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Effect, Layer } from "effect"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { Config } from "@novaclaw/core/config"
import { ConfigProjection } from "@novaclaw/core/config-projection"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { CapabilityRegistry } from "@novaclaw/core/effect/capability-registry"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { PermissionV2 } from "@novaclaw/core/permission"
import { SessionV2 } from "@novaclaw/core/session"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { ConfigureTool } from "@novaclaw/core/tool/configure"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { it } from "./lib/effect"
import { bypassedPolicyGate, executeTool, toolIdentity } from "./lib/tool"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"


const sessionID = SessionV2.ID.make("ses_configure_tool")

const outputStore = Layer.mock(ToolOutputStore.Service, {
  bound: (input) => Effect.succeed({ output: input.output, outputPaths: [] }),
})

const configStub = Layer.succeed(Config.Service, Config.Service.of({ entries: () => Effect.succeed([]) }))

const emptyCapabilities = Layer.succeed(
  CapabilityRegistry.Service,
  CapabilityRegistry.Service.of({
    inspect: () => Effect.succeed([]),
    lines: () => Effect.succeed([]),
    retry: (name) => Effect.fail(new CapabilityRegistry.NotFoundError({ name })),
    register: () => Effect.void,
  }),
)

type Asserted = {
  action: string
  resources: readonly string[]
  save?: readonly string[]
  metadata?: Record<string, unknown>
}

const recording = (into: Asserted[]) =>
  Layer.mock(PermissionV2.Service, {
    assert: (input) =>
      Effect.sync(() => {
        into.push({
          action: input.action,
          resources: input.resources,
          ...(input.save ? { save: input.save } : {}),
          ...(input.metadata ? { metadata: input.metadata as Record<string, unknown> } : {}),
        })
      }),
  })

const denying = Layer.mock(PermissionV2.Service, {
  assert: () => Effect.fail(new PermissionV2.DeniedError({ rules: [] })),
})

const withTool = <A, E, R>(
  permission: Layer.Layer<PermissionV2.Service>,
  body: (input: {
    registry: ToolRegistry.Interface
    settings: SettingsConfigStore.Interface
    catalog: CatalogStore.Interface
  }) => Effect.Effect<A, E, R>,
  capabilityLayer: Layer.Layer<CapabilityRegistry.Service> = emptyCapabilities,
  schedulerLayer: Layer.Layer<SessionScheduler.Service> = SessionScheduler.layer,
) =>
  Effect.gen(function* () {
    return yield* body({
      registry: yield* ToolRegistry.Service,
      settings: yield* SettingsConfigStore.Service,
      catalog: yield* CatalogStore.Service,
    })
  }).pipe(
    Effect.provide(
      AppNodeBuilder.build(
        LayerNode.group([
          ToolRegistry.node,
          ToolRegistry.toolsNode,
          ConfigureTool.node,
          Database.node,
          SettingsConfigStore.node,
          CatalogStore.node,
        ]),
        [
          [ToolOutputStore.node, outputStore],
          [ToolPolicyGate.node, bypassedPolicyGate],
          [PermissionV2.node, permission],
          [Config.node, configStub],
          [CapabilityRegistry.node, capabilityLayer],
          [SessionScheduler.node, schedulerLayer],
        ],
      ),
    ),
  )

let callCounter = 0
const call = (registry: ToolRegistry.Interface, input: unknown) =>
  executeTool(registry, {
    sessionID,
    ...toolIdentity,
    call: { type: "tool-call", id: `call-${++callCounter}`, name: "configure", input },
  })

const textOf = (result: { type: string; value: unknown }) => String(result.value)


describe("ruling 4: every Config.Info key is classified, and an unclassified one is privileged", () => {
  test("the table and the schema agree, in BOTH directions", () => {
    const schemaKeys = Object.keys(Config.Info.fields).sort()
    const tableKeys = Object.keys(ConfigureTool.KEY_TIERS).sort()

    expect(schemaKeys.length).toBeGreaterThan(30)

    expect(schemaKeys.filter((key) => !tableKeys.includes(key))).toEqual([])
    expect(tableKeys.filter((key) => !schemaKeys.includes(key))).toEqual([])
  })

  test("the partition is what it claims — pinned by name so a re-pricing is a visible decision", () => {
    const of = (tier: ConfigureTool.Tier) =>
      Object.entries(ConfigureTool.KEY_TIERS)
        .filter(([, value]) => value === tier)
        .map(([key]) => key)
        .sort()

    expect(of("operational")).toEqual([
      "$schema",
      "attachments",
      "devices",
      "folder_bookmarks",
      "interactive_priority",
      "log",
      "model_order",
      "officer_order",
      "provider_connection",
      "provider_media_limit",
      "provider_reasoning_effort",
      "provider_recovery",
      "provider_repetition_floor",
      "provider_route_profile",
      "provider_session_affinity",
      "provider_unsupported_parameters",
      "scheduler_slice_book",
      "tool_output",
    ])

    expect(of("consequential")).toEqual([
      "expertise",
      "harness_drives",
      "max_officers",
      "model",
      "provider_capability",
      "provider_presets",
      "resource_pressure",
      "snapshots",
      "storage",
      "tool_routing",
      "trash",
      "watcher",
    ])

    expect(of("privileged")).toEqual([
      "agents",
      "capability_services",
      "commands",
      "community",
      "computer",
      "default_agent",
      "endpoint_credentials",
      "experimental",
      "formatter",
      "instances",
      "local_model_catalog",
      "mcp",
      "models",
      "offline",
      "permissions",
      "references",
      "server",
      "tool_policy",
      "user_profile",
      "username",
      "web_search",
    ])

    expect(of("operational").length + of("consequential").length + of("privileged").length).toBe(
      Object.keys(Config.Info.fields).length,
    )
  })

  test("tierOf defaults to privileged — and the default is not simply what it always answers", () => {
    expect(ConfigureTool.tierOf("a_key_invented_next_month")).toBe("privileged")
    expect(ConfigureTool.tierOf("")).toBe("privileged")
    expect(ConfigureTool.tierOf("tool_output")).toBe("operational")
    expect(ConfigureTool.tierOf("model")).toBe("consequential")
  })

  test("the two gated tiers spend DIFFERENT actions, and operational spends none", () => {
    expect(ConfigureTool.TIER_ACTION.consequential).toBe("configure")
    expect(ConfigureTool.TIER_ACTION.privileged).toBe("configure_privileged")
    expect(ConfigureTool.TIER_ACTION.consequential).not.toBe(ConfigureTool.TIER_ACTION.privileged)
    expect(Object.keys(ConfigureTool.TIER_ACTION).sort()).toEqual(["consequential", "privileged"])
  })

  test("the tool's own name IS the consequential action — one string, now spelled in two files", () => {
    expect(ConfigureTool.TIER_ACTION.consequential).toBe(ConfigureTool.name)
    expect(ConfigureTool.TIER_ACTION.privileged).toBe(`${ConfigureTool.name}_privileged`)
    expect(ConfigureTool.name).toBe("configure")
  })
})


describe("the ESM cycle stays gone: config-tier.ts is a leaf", () => {
  const srcDir = path.join(import.meta.dir, "..", "src")

  const codeOf = (file: string): string =>
    fs
      .readFileSync(path.join(srcDir, file), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1")

  const runtimeImports = (file: string): string[] => {
    const code = codeOf(file)
    const found: string[] = []
    for (const match of code.matchAll(/(?:^|\n)\s*import\s+([\s\S]*?)from\s*["']([^"']+)["']/g)) {
      if (/^\s*type\s/.test(match[1]!)) continue
      found.push(match[2]!)
    }
    for (const match of code.matchAll(/(?:^|\n)\s*export\s+(?!type\b)([\s\S]*?)from\s*["']([^"']+)["']/g)) {
      found.push(match[2]!)
    }
    return found
  }

  test("config-tier.ts imports NOTHING at runtime but itself", () => {
    const imports = runtimeImports("config-tier.ts")
    expect(imports).toEqual(["./config-tier"])
    expect(codeOf("config-tier.ts")).toContain('import type { Config } from "./config"')
  })

  test("the scanner is not blind — it sees the edges the two consumers really have", () => {
    expect(runtimeImports("config-projection.ts")).toContain("./config-tier")
    expect(runtimeImports("tool/configure.ts")).toContain("../config-tier")
    expect(runtimeImports("tool/configure.ts")).toContain("../config-projection")
  })

  test("config-projection.ts does not import the tool — the edge that closed the cycle", () => {
    expect(runtimeImports("config-projection.ts")).not.toContain("./tool/configure")
    expect(codeOf("tool/configure.ts")).not.toContain('import("../config-projection")')
  })
})


describe("ruling 4: an operational write proceeds, a consequential one asks, a privileged one asks louder", () => {
  it.live("a tier-1 write lands with NO consent card at all", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "set", config: { tool_output: { max_lines: 42 } } })
        expect(result.type).toBe("text")
        expect(textOf(result)).toContain("tool_output")

        expect(asserted).toEqual([])
        expect((yield* settings.all()).tool_output).toEqual({ max_lines: 42 })
      }),
    )
  })

  it.live("device set and remove notify the host scheduler after the store commits", () => {
    const scheduler = SessionScheduler.make()
    const observations: unknown[] = []
    const schedulerLayer = Layer.effect(SessionScheduler.Service, Effect.gen(function* () {
      const settings = yield* SettingsConfigStore.Service
      return SessionScheduler.Service.of({
        ...scheduler,
        refreshDevices: () => Effect.map(settings.all(), (all) => { observations.push(all.devices) }),
      })
    })).pipe(Layer.provide(SettingsConfigStore.defaultLayer))
    return withTool(recording([]), ({ registry }) => Effect.gen(function* () {
      const set = yield* call(registry, {
        op: "set",
        config: { devices: { d: { endpoints: ["http://127.0.0.1:8000"], concurrency: 1 } } },
      })
      expect(set.type).toBe("text")
      const removed = yield* call(registry, { op: "remove", paths: [["devices", "d"]] })
      expect(removed.type).toBe("text")
      expect(observations).toEqual([
        { d: { endpoints: ["http://127.0.0.1:8000"], concurrency: 1 } },
        {},
      ])
    }), emptyCapabilities, schedulerLayer)
  })

  it.live("a consequential write asks on `configure`, scoped to the key, and lands", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "set", config: { snapshots: false } })
        expect(result.type).toBe("text")

        expect(asserted).toHaveLength(1)
        expect(asserted[0]!.action).toBe("configure")
        expect(asserted[0]!.resources).toEqual(["snapshots"])
        expect(asserted[0]!.save).toEqual(["snapshots"])
        expect(asserted[0]!.save).not.toContain("*")

        expect((yield* settings.all()).snapshots).toBe(false)
      }),
    )
  })

  it.live("a privileged write asks on `configure_privileged`", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "set", config: { username: "Nova Operator" } })
        expect(result.type).toBe("text")

        expect(asserted).toHaveLength(1)
        expect(asserted[0]!.action).toBe("configure_privileged")
        expect(asserted[0]!.resources).toEqual(["username"])
        expect((yield* settings.all()).username).toBe("Nova Operator")
      }),
    )
  })

  it.live("a mixed patch asks ONCE PER TIER, and each card carries only its own tier's keys", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings, catalog }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, {
          op: "set",
          config: { tool_output: { max_bytes: 1024 }, model: "spark/qwen", username: "Nova Operator" },
        })
        expect(result.type).toBe("text")

        expect(asserted.map((entry) => entry.action)).toEqual(["configure", "configure_privileged"])
        expect(asserted[0]!.resources).toEqual(["model"])
        expect(asserted[1]!.resources).toEqual(["username"])
        for (const entry of asserted) expect(entry.resources).not.toContain("tool_output")
        expect(asserted[0]!.metadata).toEqual({ tier: "consequential", values: { model: "spark/qwen" } })

        const all = yield* settings.all()
        expect(all.tool_output).toEqual({ max_bytes: 1024 })
        expect(all.username).toBe("Nova Operator")
        expect(yield* catalog.getDefault()).toBe("spark/qwen")
      }),
    )
  })
})

describe("the tool reaches EVERY store the router writes to", () => {
  it.live("a patch touching every store-backed key commits, and every key is consumed", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, catalog }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, {
          op: "set",
          config: {
            models: { m1: { name: "M1", url: "http://spark.test/v1" } },
            agents: { build: { description: "the builder" } },
            commands: { deploy: { template: "run it" } },
            references: { docs: { path: "/docs" } },
          },
        })
        expect(result.type).toBe("text")
        for (const key of ["models", "agents", "commands", "references"]) expect(textOf(result)).toContain(key)
        expect(textOf(result)).not.toContain("DISCARDED")

        expect(Object.keys(yield* catalog.providers())).toContain("spark.test")
        expect(asserted).toHaveLength(1)
        expect(asserted[0]!.action).toBe("configure_privileged")
        expect([...asserted[0]!.resources].sort()).toEqual(["agents", "commands", "models", "references"])
      }),
    )
  })
})

describe("capability repair: retry the live refusal without restarting", () => {
  it.live("delegates to the registry and reports the state returned by the new attempt", () => {
    const retried: string[] = []
    const capabilityLayer = Layer.succeed(
      CapabilityRegistry.Service,
      CapabilityRegistry.Service.of({
        inspect: () => Effect.succeed([{ name: "memory", status: { state: "idle" as const } }]),
        lines: () => Effect.succeed([]),
        retry: (name) =>
          Effect.sync(() => {
            retried.push(name)
            return { state: "ready" as const, since: 123 }
          }),
        register: () => Effect.void,
      }),
    )
    return withTool(
      recording([]),
      ({ registry }) =>
        Effect.gen(function* () {
          const result = yield* call(registry, { op: "retry", capability: "memory" })
          expect(result.type).toBe("text")
          expect(textOf(result)).toBe('Capability "memory" is ready after retry.')
          expect(retried).toEqual(["memory"])
        }),
      capabilityLayer,
    )
  })

  it.live("names an unknown target and lists the capabilities this graph actually declares", () => {
    const capabilityLayer = Layer.succeed(
      CapabilityRegistry.Service,
      CapabilityRegistry.Service.of({
        inspect: () => Effect.succeed([{ name: "memory", status: { state: "idle" as const } }]),
        lines: () => Effect.succeed([]),
        retry: (name) => Effect.fail(new CapabilityRegistry.NotFoundError({ name })),
        register: () => Effect.void,
      }),
    )
    return withTool(
      recording([]),
      ({ registry }) =>
        Effect.gen(function* () {
          const result = yield* call(registry, { op: "retry", capability: "not-real" })
          expect(result.type).toBe("error")
          expect(textOf(result)).toContain('no capability named "not-real"')
          expect(textOf(result)).toContain("Available capabilities: memory")
        }),
      capabilityLayer,
    )
  })
})


describe("ruling 2: a write that did not happen never reports success", () => {
  it.live("a refused write changes NOTHING, and reports the kernel's own denial", () =>
    withTool(denying, ({ registry, settings }) =>
      Effect.gen(function* () {
        yield* settings.set("username", "before-the-refused-write")

        const result = yield* call(registry, { op: "set", config: { username: "after-the-refused-write" } })
        expect(result.type).toBe("error")
        expect(textOf(result)).toContain("Nothing was written")
        expect(textOf(result)).toContain("Permission denied by policy")

        expect((yield* settings.all()).username).toBe("before-the-refused-write")
      }),
    ),
  )

  it.live("an undeclared key is refused BY NAME, and the rest of the patch does not sneak through", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, {
          op: "set",
          config: { shel: "pwsh", tool_output: { max_lines: 7 } },
        })
        expect(result.type).toBe("error")
        expect(textOf(result)).toContain('"shel"')
        expect(textOf(result)).toContain("snapshots")

        expect(asserted).toEqual([])
        expect((yield* settings.all()).tool_output).toBeUndefined()
      }),
    )
  })

  it.live("a value that does not fit the schema names the offending key and writes nothing", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "set", config: { snapshots: "yes please" } })
        expect(result.type).toBe("error")
        expect(textOf(result)).toContain("snapshots")
        expect(asserted).toEqual([])
        expect((yield* settings.all()).snapshots).toBeUndefined()
      }),
    )
  })

  it.live("a NESTED field this instance does not have is refused by name, not silently dropped", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "set", config: { tool_output: { max_linez: 5 } } })
        expect(result.type).toBe("error")
        expect(textOf(result)).toContain("tool_output")
        expect(textOf(result)).toContain("max_linez")
        expect((yield* settings.all()).tool_output).toBeUndefined()

        const mcp = yield* call(registry, {
          op: "set",
          config: { mcp: { servers: { fs: { type: "local", command: ["npx", "x"], enabled: true } } } },
        })
        expect(mcp.type).toBe("error")
        expect(textOf(mcp)).toContain("enabled")
        expect((yield* settings.all()).mcp).toBeUndefined()

        expect(asserted).toEqual([])
      }),
    )
  })

  it.live("the endpoint repairs the self-healing law depends on are accepted verbatim", () =>
    withTool(recording([]), ({ registry, catalog }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, {
          op: "set",
          config: {
            provider_presets: { anthropic: { baseURL: "https://api.anthropic.com/v1" } },
            local_model_catalog: {
              runtime: { url: "https://mirror.example/llama.zip", sha256: "a".repeat(64) },
            },
            models: { "qwen3.6-35b": { url: "http://192.168.178.40:8000/v1" } },
          },
        })
        expect(result.type).toBe("text")
        expect(textOf(result)).toContain("provider_presets")
        expect(textOf(result)).toContain("local_model_catalog")
        expect(Object.keys(yield* catalog.providers())).toContain("192.168.178.40:8000")
      }),
    ),
  )

  it.live("⚠️ a URL-ONLY `models.<id>.api` fragment is refused — and that is a KERNEL shape limit", () =>
    withTool(recording([]), ({ registry }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, {
          op: "set",
          config: { models: { spark: { api: { url: "http://192.168.178.40:8000/v1" } } } },
        })
        expect(result.type).toBe("error")
        expect(textOf(result)).toContain("models")
      }),
    ),
  )

  it.live("an empty patch is refused rather than reported as a successful no-op", () =>
    withTool(recording([]), ({ registry }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "set", config: {} })
        expect(result.type).toBe("error")
        expect(textOf(result)).toContain("Nothing was written")
      }),
    ),
  )

  it.live("a key the router ACCEPTS AND DISCARDS is not reported as stored", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, {
          op: "set",
          config: { $schema: "https://novaclaw.app/config.json", username: "Nova Operator" },
        })
        expect(result.type).toBe("text")
        expect(textOf(result)).toContain("Saved to this instance's configuration: username")
        expect(textOf(result)).toContain("DISCARDED")
        expect(textOf(result)).toContain("$schema")

        expect(asserted.map((entry) => entry.action)).toEqual(["configure_privileged"])
        expect((yield* settings.all()).username).toBe("Nova Operator")
      }),
    )
  })
})


describe("read: no consent card, and no credentials", () => {
  it.live("reading asserts nothing and shows each key's tier", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry }) =>
      Effect.gen(function* () {
        const survey = yield* call(registry, { op: "read" })
        expect(survey.type).toBe("text")
        expect(textOf(survey)).toContain("username [privileged]")
        expect(textOf(survey)).toContain("tool_output [operational]")
        expect(textOf(survey)).toContain("model [consequential]")
        expect(asserted).toEqual([])
      }),
    )
  })

  it.live("this instance's own API token and its peer tokens read back REDACTED", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        yield* call(registry, { op: "set", config: { server: { port: 4096, password: "hunter2" } } })
        yield* call(registry, {
          op: "set",
          config: { instances: [{ name: "spark", url: "http://10.0.0.5:4096", token: "peer-secret" }] },
        })

        const read = yield* call(registry, { op: "read", keys: ["server", "instances"] })
        const text = textOf(read)
        const stored = yield* settings.all()
        expect((stored.server as { password?: string }).password).toBe("hunter2")
        expect((stored.instances as readonly { token?: string }[])[0]!.token).toBe("peer-secret")
        expect(text).not.toContain("hunter2")
        expect(text).not.toContain("peer-secret")
        expect(text).toContain(ConfigureTool.REDACTED)
        expect(text).toContain("4096")
        expect(text).toContain("http://10.0.0.5:4096")
      }),
    )
  })

  it.live("the read op's redactor is the schema marker: it closes three leaks the name test had", () =>
    withTool(recording([]), ({ registry, settings }) =>
      Effect.gen(function* () {
        yield* settings.set("mcp", {
          servers: {
            weather: {
              type: "remote",
              url: "https://weather.example/mcp",
              oauth: { client_id: "public-id", client_secret: "oauth-client-secret" },
            },
            files: {
              type: "local",
              command: ["node", "server.js"],
              environment: { PATH: "/usr/bin", SERVICE_TOKEN: "ghp-local-mcp-env" },
            },
          },
        })

        const text = textOf(yield* call(registry, { op: "read", keys: ["mcp"] }))

        const stored = yield* settings.all()
        const raw = JSON.stringify(stored.mcp)
        for (const secret of ["oauth-client-secret", "ghp-local-mcp-env"]) expect(raw).toContain(secret)

        const byName = JSON.stringify(ConfigureTool.redactSecrets(stored.mcp))
        expect(byName).toContain("oauth-client-secret")
        expect(byName).toContain("ghp-local-mcp-env")

        expect(text).not.toContain("oauth-client-secret")
        expect(text).not.toContain("ghp-local-mcp-env")
        expect(text).toContain(ConfigureTool.REDACTED)
        expect(text).toContain("public-id")
        expect(text).toContain("https://weather.example/mcp")
        expect(text).toContain("SERVICE_TOKEN")
        expect(text).toContain("PATH")
        expect(text).not.toContain("/usr/bin")
      }),
    ),
  )

  it.live("…and it stops OVER-redacting an MCP server a user named `headers`, which made that repair unmakeable", () =>
    withTool(recording([]), ({ registry, settings }) =>
      Effect.gen(function* () {
        yield* settings.set("mcp", {
          servers: { headers: { type: "remote", url: "https://named-headers.example/mcp" } },
        })

        const stored = yield* settings.all()
        const byName = ConfigureTool.redactSecrets(stored.mcp) as {
          servers: { headers: { type: string; url: string } }
        }
        expect(byName.servers.headers.url).toBe(ConfigureTool.REDACTED)

        const text = textOf(yield* call(registry, { op: "read", keys: ["mcp"] }))
        expect(text).toContain("https://named-headers.example/mcp")
        expect(text).toContain("remote")
      }),
    ),
  )

  it.live("reading an undeclared key is refused by name", () =>
    withTool(recording([]), ({ registry }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "read", keys: ["providerz"] })
        expect(result.type).toBe("error")
        expect(textOf(result)).toContain('"providerz"')
      }),
    ),
  )
})


describe("schema: an agent can discover what is settable", () => {
  it.live("the survey names every key with its tier, and asserts nothing", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "schema" })
        expect(result.type).toBe("text")
        const text = textOf(result)

        const missing = ConfigProjection.keys().filter((key) => !text.includes(`\n${key} [`))
        expect(missing).toEqual([])
        expect(ConfigProjection.keys().length).toBeGreaterThan(40)
        expect(text).toContain("username [privileged]")
        expect(text).toContain("tool_output [operational]")
        expect(text).toContain("model [consequential]")
        expect(text).toContain('{"op":"schema","keys":["models"],"depth":2}')
        expect(text).toContain("Paths are SEGMENT ARRAYS")

        expect(asserted).toEqual([])
      }),
    )
  })

  it.live("the survey describes the SCHEMA and never the stored values", () =>
    withTool(recording([]), ({ registry, settings }) =>
      Effect.gen(function* () {
        yield* settings.set("username", "a-value-only-this-instance-has")
        yield* settings.set("server", { port: 4096, password: "hunter2" })

        for (const input of [{ op: "schema" }, { op: "schema", keys: ["username", "server"], depth: 2 }]) {
          const text = textOf(yield* call(registry, input))
          expect(textOf(yield* call(registry, { op: "read", keys: ["username"] }))).toContain(
            "a-value-only-this-instance-has",
          )
          expect(text).not.toContain("a-value-only-this-instance-has")
          expect(text).not.toContain("hunter2")
          expect(text).toContain("username")
        }
      }),
    ),
  )

  it.live("one key comes back with its fields, its legal values and its WRITE SHAPE", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry }) =>
      Effect.gen(function* () {
        const text = textOf(yield* call(registry, { op: "schema", keys: ["models"], depth: 3 }))

        expect(text).toContain('type="aisdk"')
        expect(text).toContain('type="native"')
        expect(text).toContain("A branch that carries `type` is chosen by it")
        expect(text).toContain("{id}")
        expect(text).toContain('["models","<key>","request"]')
        expect(text).toContain("[secret — writable, never read back]")
        expect(text).toContain("[the apiKey entry is secret — writable, never read back]")
        expect(text).toContain("price: privileged")
        expect(text).toContain('{"op":"remove","paths":[["<key>","<segment>"]]}')

        expect(asserted).toEqual([])
      }),
    )
  })

  it.live("an undeclared key is refused BY NAME, exactly as read and remove refuse one", () =>
    withTool(recording([]), ({ registry }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "schema", keys: ["providerz"] })
        expect(result.type).toBe("error")
        expect(textOf(result)).toContain('"providerz"')
        expect(textOf(result)).toContain("models")
      }),
    ),
  )

  it.live("an empty or all-blank `keys` surveys everything rather than describing nothing", () =>
    withTool(recording([]), ({ registry }) =>
      Effect.gen(function* () {
        for (const keys of [[], ["", "   "]]) {
          const text = textOf(yield* call(registry, { op: "schema", keys }))
          expect(text).toContain("configuration schema")
          expect(text).toContain("username [privileged]")
        }
      }),
    ),
  )

  it.live("depth is CLAMPED, not refused — and the clamp is visible in the reply", () =>
    withTool(recording([]), ({ registry }) =>
      Effect.gen(function* () {
        const at = (depth: number) => call(registry, { op: "schema", keys: ["models"], depth })
        const shallow = textOf(yield* at(0))
        const deep = textOf(yield* at(40))
        expect(shallow).not.toContain('["models","<key>","api"]')
        expect(deep).toContain('["models","<key>","api"]')
        expect(deep.length).toBeGreaterThan(shallow.length)
        expect(deep).toBe(textOf(yield* at(4)))
      }),
    ),
  )

  test("schemaDepth clamps every shape a model can send", () => {
    expect(ConfigureTool.schemaDepth(undefined)).toBe(1)
    expect(ConfigureTool.schemaDepth(2)).toBe(2)
    expect(ConfigureTool.schemaDepth(0)).toBe(0)
    expect(ConfigureTool.schemaDepth(40)).toBe(4)
    expect(ConfigureTool.schemaDepth(-3)).toBe(0)
    expect(ConfigureTool.schemaDepth(2.9)).toBe(2)
    expect(ConfigureTool.schemaDepth(Number.NaN)).toBe(1)
    expect(ConfigureTool.schemaDepth(Number.POSITIVE_INFINITY)).toBe(1)
    expect(ConfigureTool.schemaDepth(Number.NEGATIVE_INFINITY)).toBe(1)
  })
})

describe("a repair the schema op describes actually lands", () => {
  it.live("describe models → write exactly what it prescribes → read the store back", () =>
    withTool(recording([]), ({ registry, catalog }) =>
      Effect.gen(function* () {
        const described = textOf(yield* call(registry, { op: "schema", keys: ["models"], depth: 3 }))
        expect(described).toContain('type="aisdk"')
        expect(described).toContain('type="native"')
        expect(described).toContain("A branch that carries `type` is chosen by it")
        expect(described).toContain('["models","<key>","request"]')
        expect(described).toContain(
          "Send only the fields you are changing — every field is optional and objects merge.",
        )

        const created = yield* call(registry, {
          op: "set",
          config: {
            models: {
              "holo3.1": {
                name: "Holo 3.1",
                url: "http://127.0.0.1:9/v1",
                endpointName: "Drill",
                api: { type: "native", url: "http://127.0.0.1:9/v1", settings: {} },
              },
            },
          },
        })
        expect(created.type).toBe("text")

        const patched = yield* call(registry, {
          op: "set",
          config: {
            models: {
              "holo3.1": { request: { body: { chat_template_kwargs: { enable_thinking: false } } } },
            },
          },
        })
        expect(patched.type).toBe("text")

        expect(Object.keys(yield* catalog.providers())).toContain("127.0.0.1:9")
        const line = textOf(yield* call(registry, { op: "read", keys: ["models"] }))
          .split("\n")
          .find((entry) => entry.startsWith("models ["))!
        expect(line).not.toContain("truncated")
        const stored = JSON.parse(line.slice(line.indexOf("= ") + 2)) as Record<
          string,
          { name?: string; url?: string; endpointName?: string; api?: { url?: string }; request?: unknown }
        >
        const model = stored["holo3.1"]!
        expect(model.request).toEqual({ body: { chat_template_kwargs: { enable_thinking: false } } })
        expect(model.name).toBe("Holo 3.1")
        expect(model.url).toBe("http://127.0.0.1:9/v1")
        expect(model.endpointName).toBe("Drill")
        expect(model.api?.url).toBe("http://127.0.0.1:9/v1")
      }),
    ),
  )

  it.live("…and the write the schema REFUSES to license is refused by the surface too", () =>
    withTool(recording([]), ({ registry, catalog }) =>
      Effect.gen(function* () {
        const described = textOf(yield* call(registry, { op: "schema", keys: ["models"], depth: 3 }))
        expect(described).toContain("A branch that carries `type` is chosen by it")

        const result = yield* call(registry, {
          op: "set",
          config: { models: { drill: { api: { url: "http://moved.example/v1" } } } },
        })
        expect(result.type).toBe("error")
        expect(Object.keys(yield* catalog.providers())).not.toContain("moved.example")
      }),
    ),
  )
})


describe("redactSecrets", () => {
  test("replaces credential-shaped STRINGS and header values, and nothing else", () => {
    expect(
      ConfigureTool.redactSecrets({
        server: { port: 4096, password: "hunter2", hostname: "0.0.0.0" },
        instances: [{ name: "spark", url: "http://x", token: "peer" }],
        providers: { spark: { name: "Spark", request: { headers: { Authorization: "Bearer sk-1" } } } },
      }),
    ).toEqual({
      server: { port: 4096, password: ConfigureTool.REDACTED, hostname: "0.0.0.0" },
      instances: [{ name: "spark", url: "http://x", token: ConfigureTool.REDACTED }],
      providers: { spark: { name: "Spark", request: { headers: { Authorization: ConfigureTool.REDACTED } } } },
    })
  })

  test("a record KEY spelled like a secret is not mistaken for one (negative control)", () => {
    expect(ConfigureTool.redactSecrets({ providers: { token: { name: "A provider called token" } } })).toEqual({
      providers: { token: { name: "A provider called token" } },
    })
    expect(ConfigureTool.redactSecrets({ snapshots: false, tool_output: { max_lines: 5 } })).toEqual({
      snapshots: false,
      tool_output: { max_lines: 5 },
    })
  })
})

describe("formatWrite", () => {
  test("separates what was stored from what was accepted and discarded", () => {
    const message = ConfigureTool.formatWrite({
      requested: ["$schema", "snapshots"],
      consumed: new Set(["snapshots"]),
    })
    expect(message).toContain("Saved to this instance's configuration: snapshots")
    expect(message).toContain("DISCARDED")
    expect(message).toContain("$schema")
    expect(ConfigureTool.formatWrite({ requested: ["snapshots"], consumed: new Set(["snapshots"]) })).not.toContain(
      "DISCARDED",
    )
    expect(ConfigureTool.formatWrite({ requested: ["$schema"], consumed: new Set() })).toContain("Nothing was stored")
  })
})


describe("configure remove — the agent's half of the deletion verb", () => {
  it.live("removes ONE mcp server and leaves its sibling, asking on the key's own tier", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        yield* settings.set("mcp", {
          servers: {
            filesystem: { type: "local", command: ["npx", "x"] },
            weather: { type: "remote", url: "https://example.invalid/mcp" },
          },
        })

        const result = yield* call(registry, { op: "remove", paths: [["mcp", "servers", "weather"]] })
        expect(textOf(result)).toContain("Removed")

        expect(asserted).toHaveLength(1)
        expect(asserted[0]!.resources).toEqual(["mcp"])

        const stored = (yield* settings.all()).mcp as { servers: Record<string, unknown> }
        expect(Object.keys(stored.servers)).toEqual(["filesystem"])
      }),
    )
  })

  it.live("a path that names nothing removes NOTHING and says which path was wrong", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry, settings }) =>
      Effect.gen(function* () {
        yield* settings.set("mcp", { servers: { filesystem: { type: "local", command: ["npx", "x"] } } })

        const result = yield* call(registry, {
          op: "remove",
          paths: [
            ["mcp", "servers", "filesystem"],
            ["mcp", "servers", "ghost"],
          ],
        })
        expect(textOf(result)).toContain("Nothing was removed")
        expect(textOf(result)).toContain("ghost")

        const stored = (yield* settings.all()).mcp as { servers: Record<string, unknown> }
        expect(Object.keys(stored.servers)).toEqual(["filesystem"])
      }),
    )
  })

  it.live("a refused consent card removes nothing at all", () =>
    withTool(denying, ({ registry, settings }) =>
      Effect.gen(function* () {
        yield* settings.set("mcp", { servers: { filesystem: { type: "local", command: ["npx", "x"] } } })
        const result = yield* call(registry, { op: "remove", paths: [["mcp", "servers", "filesystem"]] })
        expect(textOf(result)).toContain("Nothing was removed")
        const stored = (yield* settings.all()).mcp as { servers: Record<string, unknown> }
        expect(Object.keys(stored.servers)).toEqual(["filesystem"])
      }),
    ),
  )

  it.live("an unknown top-level key is refused by name, before any card is raised", () => {
    const asserted: Asserted[] = []
    return withTool(recording(asserted), ({ registry }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "remove", paths: [["provider_preset", "x"]] })
        expect(textOf(result)).toContain("not a configuration key")
        expect(asserted).toEqual([])
      }),
    )
  })

  it.live("an empty path list is refused rather than reported as a successful no-op", () =>
    withTool(recording([]), ({ registry }) =>
      Effect.gen(function* () {
        const result = yield* call(registry, { op: "remove", paths: [] })
        expect(textOf(result)).toContain("Nothing was removed")
      }),
    ),
  )
})
