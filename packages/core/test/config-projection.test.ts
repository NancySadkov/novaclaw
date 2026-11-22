import { describe, expect, test } from "bun:test"
import { Effect, Exit, Layer, Schema } from "effect"
import { ConfigAnnotation } from "@novaclaw/schema/config-annotation"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { CommandConfigStore } from "@novaclaw/core/command-config-store"
import { Config } from "@novaclaw/core/config"
import { ConfigComputer } from "@novaclaw/core/config/computer"
import { ConfigProviderConnection } from "@novaclaw/core/config/provider-connection"
import { ConfigProjection } from "@novaclaw/core/config-projection"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { ReferenceConfigStore } from "@novaclaw/core/reference-config-store"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { ConfigureTool } from "@novaclaw/core/tool/configure"
import { it } from "./lib/effect"



const STRICT = { errors: "all", onExcessProperty: "error", propertyOrder: "original" } as const
const LENIENT = { errors: "all" } as const

const PROBE_ID = "probe-id"

const documentAt = (path: readonly string[], leaf: unknown): Record<string, unknown> => {
  const segments = path.map((segment) => (segment === "<key>" ? PROBE_ID : segment))
  let value: unknown = leaf
  for (let index = segments.length - 1; index >= 1; index -= 1) value = { [segments[index]!]: value }
  return { [segments[0]!]: value }
}

const decodes = (document: unknown, options: typeof STRICT | typeof LENIENT = STRICT) =>
  Exit.isSuccess(Schema.decodeUnknownExit(Config.Info)(document, options))

const failureText = (document: unknown) => {
  const exit = Schema.decodeUnknownExit(Config.Info)(document, STRICT)
  return Exit.isFailure(exit) ? String(exit.cause) : ""
}

const patchableNodes = (depth = 5): ConfigProjection.Field[] => {
  const out: ConfigProjection.Field[] = []
  const visit = (field: ConfigProjection.Field, remaining: number) => {
    out.push(field)
    if (remaining <= 0 || field.write.kind !== "merge") return
    for (const child of ConfigProjection.describe(field.path, 1)?.children ?? []) visit(child, remaining - 1)
  }
  for (const name of ConfigProjection.keys()) {
    const key = ConfigProjection.describe([name], 1)
    if (key !== undefined) visit(key, depth)
  }
  return out
}


describe("the write shape is a measurement", () => {
  test("every node the projection calls partially patchable ACCEPTS a fragment; every whole-only node refuses one", () => {
    const nodes = patchableNodes()
    expect(nodes.length).toBeGreaterThan(80)

    const merge = nodes.filter((node) => node.write.kind === "merge")
    const whole = nodes.filter((node) => node.write.kind === "whole")
    const variant = nodes.filter((node) => node.write.kind === "variant")
    const replace = nodes.filter((node) => node.write.kind === "replace")
    expect(merge.length).toBeGreaterThan(20)
    expect(whole.length).toBeGreaterThan(0)
    expect(variant.length).toBeGreaterThan(0)
    expect(replace.length).toBeGreaterThan(5)

    const wrong = {
      mergeRefused: merge.filter((node) => !decodes(documentAt(node.path, {}))).map((node) => node.path.join(".")),
      wholeAccepted: whole.filter((node) => decodes(documentAt(node.path, {}))).map((node) => node.path.join(".")),
      variantAccepted: variant.filter((node) => decodes(documentAt(node.path, {}))).map((node) => node.path.join(".")),
      replaceAccepted: replace.filter((node) => decodes(documentAt(node.path, {}))).map((node) => node.path.join(".")),
    }
    expect(wrong).toEqual({ mergeRefused: [], wholeAccepted: [], variantAccepted: [], replaceAccepted: [] })
  })

  test("the strict and lenient decoders agree about an empty fragment, so one projection serves both surfaces", () => {
    const nodes = patchableNodes()
    expect(nodes.length).toBeGreaterThan(80)
    const disagree = nodes
      .filter((node) => decodes(documentAt(node.path, {}), STRICT) !== decodes(documentAt(node.path, {}), LENIENT))
      .map((node) => node.path.join("."))
    expect(disagree).toEqual([])
  })

  test("a whole-only node refuses a fragment with a MISSING KEY, which is the sentence the projection prints", () => {
    const whole = patchableNodes().filter((node) => node.write.kind === "whole")
    expect(whole.length).toBeGreaterThan(0)
    for (const node of whole) {
      const required = (node.write as { kind: "whole"; required: readonly string[] }).required
      expect(required.length).toBeGreaterThan(0)
      const text = failureText(documentAt(node.path, {}))
      expect(required.some((name) => text.includes(name))).toBe(true)
    }
  })
})


describe("the repairs AGENTS.md records as impossible — and what the projection says instead", () => {
  const apiPath = ["models", "holo3.1", "api"]

  test("🔴 models.<id>.api is an ALTERNATIVE, and the decoder refuses a bare url at every step", () => {
    const api = ConfigProjection.describe(apiPath, 0)!
    expect(api.write.kind).toBe("alternative")
    expect((api.write as { variants: readonly unknown[] }).variants).toHaveLength(3)

    expect(decodes(documentAt(apiPath, { url: "http://192.168.178.40:8010/v1" }))).toBe(false)
    expect(decodes(documentAt(apiPath, { type: "native", url: "http://192.168.178.40:8010/v1" }))).toBe(false)
    expect(decodes(documentAt(apiPath, { type: "native", url: "http://192.168.178.40:8010/v1", settings: {} }))).toBe(
      true,
    )
    expect(decodes(documentAt(apiPath, { type: "aisdk", package: "@ai-sdk/openai" }))).toBe(true)
    expect(decodes(documentAt(apiPath, { package: "@ai-sdk/openai" }))).toBe(false)
  })

  test("a union's merged children describe EVERY branch, not whichever one happens to be first", () => {
    const children = ConfigProjection.describe(apiPath, 1)!.children
    const type = children.find((child) => child.path.at(-1) === "type")!
    expect(type.values).toEqual(['"aisdk"', '"native"'])
    const pkg = children.find((child) => child.path.at(-1) === "package")!
    expect(pkg.inVariants).toHaveLength(1)
  })

  test("🔴 providers.<id>.models.<id>.request IS partially patchable — AGENTS.md's Missing-key caveat is about a DIFFERENT schema", () => {
    const path = ["models", "holo3.1", "request"]
    expect(ConfigProjection.describe(path, 0)!.write.kind).toBe("merge")
    expect(decodes(documentAt(path, { body: { chat_template_kwargs: { enable_thinking: false } } }))).toBe(true)
    expect(decodes(documentAt(["models", "holo3.1"], { name: "Holo", url: "http://spark/v1" }))).toBe(true)
  })
})


const CREDENTIALS = {
  serverPassword: "instance-incoming-token",
  peerToken: "peer-account-equivalent",
  remoteHeader: "Bearer remote-mcp",
  clientSecret: "oauth-client-secret",
  localEnv: "ghp_local_mcp_env",
  formatterEnv: "npm_formatter_env",
  providerHeader: "Bearer provider",
  bodyKey: "sk-in-request-body",
  settingsKey: "sk-in-api-settings",
  variantHeader: "Bearer model-variant",
  endpointCredential: "sk-for-the-endpoint",
} as const

const probeDocument = () => ({
  server: { port: 4096, password: CREDENTIALS.serverPassword },
  instances: [{ name: "neo", url: "http://127.0.0.1:4097", token: CREDENTIALS.peerToken }],
  mcp: {
    servers: {
      weather: {
        type: "remote",
        url: "https://weather.example/mcp",
        headers: { Authorization: CREDENTIALS.remoteHeader },
        oauth: { client_id: "public-id", client_secret: CREDENTIALS.clientSecret },
      },
      files: {
        type: "local",
        command: ["node", "server.js"],
        environment: { PATH: "/usr/bin", SERVICE_TOKEN: CREDENTIALS.localEnv },
      },
      headers: { type: "remote", url: "https://named-headers.example/mcp" },
    },
  },
  formatter: { prettier: { command: ["prettier"], environment: { NPM_TOKEN: CREDENTIALS.formatterEnv } } },
  endpoint_credentials: { "http://127.0.0.1:8000/v1": CREDENTIALS.endpointCredential },
  models: {
    "holo3.1": {
      name: "Spark Holo",
      url: "http://192.168.178.40:8010/v1",
      api: {
        type: "native",
        url: "http://192.168.178.40:8010/v1",
        settings: { apiKey: CREDENTIALS.settingsKey, baseURL: "http://192.168.178.40:8010/v1" },
      },
      request: {
        headers: { Authorization: CREDENTIALS.providerHeader },
        body: { apiKey: CREDENTIALS.bodyKey, chat_template_kwargs: { enable_thinking: false } },
      },
      variants: [{ id: "long", headers: { Authorization: CREDENTIALS.variantHeader } }],
    },
  },
})

const leaves = (value: unknown, path: string[] = [], into = new Map<string, unknown>()) => {
  if (value === null || typeof value !== "object") into.set(path.join("."), value)
  else for (const [name, entry] of Object.entries(value)) leaves(entry, [...path, name], into)
  return into
}

const survivors = (redacted: unknown) => {
  const values = new Set([...leaves(redacted).values()].map((value) => String(value)))
  return Object.entries(CREDENTIALS)
    .filter(([, secret]) => values.has(secret))
    .map(([name]) => name)
    .sort()
}

describe("the secret marker is the single source of truth", () => {
  test("the probe document really does carry every credential — otherwise the redaction assertions are vacuous", () => {
    expect(survivors(probeDocument()).length).toBe(Object.keys(CREDENTIALS).length)
    expect(survivors(probeDocument())).toEqual(Object.keys(CREDENTIALS).sort())
  })

  test("the marker hides every one of them", () => {
    expect(survivors(ConfigProjection.redact(probeDocument()))).toEqual([])
  })

  test("the name test it replaces LEAKS three of them — measured, not asserted", () => {
    expect(survivors(ConfigureTool.redactSecrets(probeDocument()))).toEqual([
      "clientSecret",
      "endpointCredential",
      "formatterEnv",
      "localEnv",
    ])
  })

  test("…and OVER-redacts a server a user named `headers`, which the marker leaves alone", () => {
    const named = (document: unknown) =>
      (document as { mcp: { servers: { headers: { type: string; url: string } } } }).mcp.servers.headers
    expect(named(ConfigureTool.redactSecrets(probeDocument())).url).toBe(ConfigureTool.REDACTED)
    expect(named(ConfigProjection.redact(probeDocument())).url).toBe("https://named-headers.example/mcp")
    expect(named(ConfigProjection.redact(probeDocument())).type).toBe("remote")
  })

  test("a named-entry marker hides the credential and KEEPS the repair target beside it", () => {
    const body = (
      ConfigProjection.redact(probeDocument()) as {
        models: { "holo3.1": { request: { body: Record<string, unknown> } } }
      }
    ).models["holo3.1"].request.body
    expect(body.apiKey).toBe(ConfigProjection.REDACTED)
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false })
  })

  test("environment KEYS survive so 'which variables are set' is still answerable", () => {
    const environment = (
      ConfigProjection.redact(probeDocument()) as {
        mcp: { servers: { files: { environment: Record<string, unknown> } } }
      }
    ).mcp.servers.files.environment
    expect(Object.keys(environment).sort()).toEqual(["PATH", "SERVICE_TOKEN"])
    expect(environment.SERVICE_TOKEN).toBe(ConfigProjection.REDACTED)
  })

  test("the marker resolves whether it is applied inside or outside the optional wrapper", () => {
    class Both extends Schema.Class<Both>("probe.Both")({
      outside: ConfigAnnotation.secret(Schema.String.pipe(Schema.optional)),
      inside: ConfigAnnotation.secret(Schema.String).pipe(Schema.optional),
      plain: Schema.String.pipe(Schema.optional),
    }) {}
    const fields = Both.fields
    expect(ConfigAnnotation.isSecret(fields.outside.ast)).toBe(true)
    expect(ConfigAnnotation.isSecret(fields.inside.ast)).toBe(false)
    expect(ConfigAnnotation.isSecret(fields.plain.ast)).toBe(false)
  })

  test("every marked path in Config.Info is pinned BY NAME, so adding or dropping a marker is a visible decision", () => {
    expect(ConfigProjection.secretPaths()).toEqual([
      "endpoint_credentials",
      "formatter.<key>.environment",
      "instances.[].token",
      "mcp.servers.<key>.environment",
      "mcp.servers.<key>.headers",
      "mcp.servers.<key>.oauth.client_secret",
      "models.<key>.api.settings.apiKey",
      "models.<key>.request.body.apiKey",
      "models.<key>.request.headers",
      "models.<key>.variants.[].body.apiKey",
      "models.<key>.variants.[].headers",
      "novagarb.token",
      "server.password",
    ])
  })

  test("no name is a credential in one union branch and a setting in another", () => {
    expect(ConfigProjection.ambiguousSecretNames()).toEqual([])

    const Safe = Schema.Struct({ kind: Schema.Literal("safe"), value: Schema.String.pipe(Schema.optional) })
    const Risky = Schema.Struct({
      kind: Schema.Literal("risky"),
      value: ConfigAnnotation.secret(Schema.String.pipe(Schema.optional)),
    })
    expect(ConfigProjection.ambiguousSecretNames({ probe: Schema.Union([Safe, Risky]) })).toEqual(["value"])
    expect(ConfigProjection.ambiguousSecretNames({ probe: Schema.Union([Safe, Safe]) })).toEqual([])
  })

  test("the enumeration and the redactor agree — a marker nothing can walk to is a marker that does nothing", () => {
    const document = probeDocument()
    const before = leaves(document)
    const after = leaves(ConfigProjection.redact(document))
    const changed = [...before.keys()].filter((path) => before.get(path) !== after.get(path))
    expect(changed.sort()).toEqual([
      "endpoint_credentials.http://127.0.0.1:8000/v1",
      "formatter.prettier.environment.NPM_TOKEN",
      "instances.0.token",
      "mcp.servers.files.environment.PATH",
      "mcp.servers.files.environment.SERVICE_TOKEN",
      "mcp.servers.weather.headers.Authorization",
      "mcp.servers.weather.oauth.client_secret",
      "models.holo3.1.api.settings.apiKey",
      "models.holo3.1.request.body.apiKey",
      "models.holo3.1.request.headers.Authorization",
      "models.holo3.1.variants.0.headers.Authorization",
      "server.password",
    ])
  })
})


describe("the projection joins the existing tables rather than restating them", () => {
  test("every Config.Info key is projected, and its price comes from KEY_TIERS", () => {
    const projected = ConfigProjection.overview()
    expect(projected.length).toBe(Object.keys(Config.Info.fields).length)
    expect(projected.length).toBeGreaterThan(40)
    const wrong = projected
      .filter((key) => key.tier !== ConfigureTool.tierOf(key.path[0]!))
      .map((key) => key.path.join("."))
    expect(wrong).toEqual([])
    expect(new Set(projected.map((key) => key.tier)).size).toBe(3)
  })

  test("storage, removability and liveness are read from the ledgers that own them", () => {
    for (const key of ConfigProjection.overview()) {
      const name = key.path[0]!
      expect(key.stored.kind === "discarded").toBe(ConfigStoreWrite.NOT_ROUTED_KEYS.has(name))
      expect(key.removable.kind === "no").toBe(ConfigStoreWrite.REMOVE_REFUSED_KEYS.has(name))
      expect(key.live.kind === "restart").toBe(ConfigStoreWrite.RESTART_REQUIRED_KEYS.has(name))
    }
    expect(ConfigStoreWrite.NOT_ROUTED_KEYS.size).toBeGreaterThan(0)
    expect(ConfigStoreWrite.REMOVE_REFUSED_KEYS.size).toBeGreaterThan(0)
    expect(ConfigStoreWrite.RESTART_REQUIRED_KEYS.size).toBe(0)
    expect(ConfigProjection.overview().filter((key) => key.live.kind === "restart")).toEqual([])
  })

  test("the rendered key states the removal verb in the shape that verb accepts", () => {
    const rendered = ConfigProjection.renderKey("models", 0)
    expect(rendered).toContain('{"paths":[["models"]]}')
    expect(rendered).not.toContain('"models.')
    expect(ConfigProjection.renderKey("providers", 0)).toContain("is not a configuration key")
  })
})


describe("authored annotations cannot drift", () => {
  const authored = () => {
    const out: { field: ConfigProjection.Field; dependency: ConfigAnnotation.Dependency }[] = []
    const visit = (field: ConfigProjection.Field, depth: number) => {
      for (const dependency of field.depends ?? []) out.push({ field, dependency })
      if (depth <= 0) return
      for (const child of ConfigProjection.describe(field.path, 1)?.children ?? []) visit(child, depth - 1)
    }
    for (const name of ConfigProjection.keys()) {
      const key = ConfigProjection.describe([name], 1)
      if (key !== undefined) visit(key, 4)
    }
    return out
  }

  test("every `depends` target resolves to a real node", () => {
    const entries = authored()
    expect(entries.length).toBeGreaterThanOrEqual(3)
    const dangling = entries
      .filter(({ dependency }) => ConfigProjection.describe(dependency.path, 0) === undefined)
      .map(({ dependency }) => dependency.path.join("."))
    expect(dangling).toEqual([])
    expect(entries.filter(({ dependency }) => dependency.source.trim().length === 0)).toEqual([])
  })

  test("`depends` is pinned by name, because adding one is a claim about another file", () => {
    expect(
      authored()
        .map(({ field, dependency }) => `${field.path.join(".")} -> ${dependency.path.join(".")} (${dependency.when})`)
        .sort(),
    ).toEqual([
      "computer.screenshotPath -> computer.display (set)",
      "server.mdnsDomain -> server.mdns (set)",
      "web_search.disabledEngines -> web_search.searxngUrl (unset)",
    ])
  })

  test("every declared default IS the compiled constant, not a copy of it", () => {
    expect(ConfigProjection.describe(["provider_connection", "stall_timeout_ms"], 0)!.default).toEqual({
      value: ConfigProviderConnection.DEFAULT_STALL_TIMEOUT_MS,
      source: "config/provider-connection.ts DEFAULT_STALL_TIMEOUT_MS",
    })
    expect(ConfigProjection.describe(["computer", "screenshotPath"], 0)!.default).toEqual({
      value: ConfigComputer.DEFAULT_SCREENSHOT_PATH,
      source: "config/computer.ts DEFAULT_SCREENSHOT_PATH",
    })
    expect(ConfigProjection.describe(["web_search", "disabledEngines"], 0)!.default).toBeUndefined()
    const emitted = ConfigProjection.renderKey("web_search", 2)
      .split("\n")
      .filter((line) => line.trim().startsWith("default:"))
    expect(emitted).toEqual([])
    expect(
      ConfigProjection.renderKey("provider_connection", 1)
        .split("\n")
        .filter((line) => line.trim().startsWith("default:")),
    ).toEqual([
      "    default: 800000 (from config/provider-connection.ts DEFAULT_STALL_TIMEOUT_MS)",
      "    default: 600000 (from config/provider-connection.ts DEFAULT_ATTEMPT_TIMEOUT_MS)",
      "    default: 180000 (from config/provider-connection.ts DEFAULT_PREFILL_TIMEOUT_MS)",
      "    default: 5000 (from config/provider-connection.ts DEFAULT_DISCOVERY_TIMEOUT_MS)",
      "    default: 45000 (from config/provider-connection.ts DEFAULT_COMPLETION_TIMEOUT_MS)",
      "    default: 120000 (from config/provider-connection.ts DEFAULT_CAPABILITY_PROBE_TIMEOUT_MS)",
      "    default: 512 (from config/provider-connection.ts DEFAULT_CAPABILITY_PROBE_MAX_TOKENS)",
    ])
  })

  test("legal values and constraints come off the schema's own checks", () => {
    expect(ConfigProjection.describe(["expertise"], 0)!.values).toEqual(['"normal"', '"advanced"', '"developer"'])
    expect(ConfigProjection.describe(["provider_connection", "stall_timeout_ms"], 0)!.constraints).toEqual([
      "integer",
      "between 30000 and 1800000",
    ])
    expect(ConfigProjection.describe(["mcp", "servers", "<key>"], 0)!.values).toBeUndefined()
  })
})


const stores = AppNodeBuilder.build(
  LayerNode.group([
    Database.node,
    SettingsConfigStore.node,
    CatalogStore.node,
    AgentConfigStore.node,
    CommandConfigStore.node,
    ReferenceConfigStore.node,
  ]),
  [],
) as Layer.Layer<
  | Database.Service
  | SettingsConfigStore.Service
  | CatalogStore.Service
  | AgentConfigStore.Service
  | CommandConfigStore.Service
  | ReferenceConfigStore.Service
>

describe("a repair the projection describes actually lands", () => {
  it.effect("a complete capability service declaration persists through the PATCH /config write path", () =>
    Effect.gen(function* () {
      const declaration = {
        capabilities: ["document.parse.native"],
        transport: {
          type: "streamable-http" as const,
          url: "http://127.0.0.1:9010/mcp",
          audience: "novaclaw-local",
        },
        locality: "local" as const,
        protocol_revision: "2025-06-18",
        types: ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
        limits: { input_bytes: 16_777_216, handle_bytes: 33_554_432 },
        resources: { estimated_resident_bytes: 1_073_741_824, estimated_peak_bytes: 1_610_612_736 },
        warmup_timeout_ms: 120_000,
        idle_timeout_ms: 300_000,
        health: { interval_ms: 30_000, timeout_ms: 5_000 },
        device: "spark-services",
      }
      const consumed = yield* ConfigStoreWrite.apply(
        Schema.decodeUnknownSync(Config.Info)({ capability_services: { anydoc: declaration } }),
      )
      expect([...consumed]).toEqual(["capability_services"])
      const stored = (yield* ConfigStoreWrite.overlay({})) as {
        capability_services: Record<string, typeof declaration>
      }
      expect(stored.capability_services.anydoc).toEqual(declaration)
    }).pipe(Effect.provide(stores)),
  )

  it.effect(
    "read the projection for models.<id>.request, send exactly what it prescribes, read the store back",
    () =>
      Effect.gen(function* () {
        const path = ["models", "holo3.1", "request"]

        const request = ConfigProjection.describe(path, 1)!
        expect(request.write.kind).toBe("merge")
        const body = request.children.find((child) => child.path.at(-1) === "body")!
        expect(body.write.kind).toBe("merge")
        expect(body.secret).toBe(false)
        expect(body.secretEntries).toEqual(["apiKey"])

        const seed = {
          models: {
            "holo3.1": {
              name: "Holo 3.1",
              url: "http://192.168.178.40:8010/v1",
              endpointName: "Spark Holo",
              api: { type: "native", url: "http://192.168.178.40:8010/v1", settings: {} },
            },
          },
        }
        yield* ConfigStoreWrite.apply(Schema.decodeUnknownSync(Config.Info)(seed))

        const patch = documentAt(path, { body: { chat_template_kwargs: { enable_thinking: false } } })
        const consumed = yield* ConfigStoreWrite.apply(Schema.decodeUnknownSync(Config.Info)(patch))
        expect([...consumed]).toEqual(["models"])

        const stored = (yield* ConfigStoreWrite.overlay({})) as {
          models: Record<string, { name?: string; url?: string; api?: { url?: string }; request?: unknown }>
        }
        const model = stored.models["holo3.1"]!
        expect(model.request).toEqual({ body: { chat_template_kwargs: { enable_thinking: false } } })
        expect(model.name).toBe("Holo 3.1")
        expect(model.url).toBe("http://192.168.178.40:8010/v1")
        expect(model.api).toMatchObject({
          type: "native",
          url: "http://192.168.178.40:8010/v1",
          settings: {},
        })
      }).pipe(Effect.provide(stores)),
  )

  it.effect("…and the write the projection REFUSES to license is refused by the surface too", () =>
    Effect.gen(function* () {
      const fragment = documentAt(["models", "holo3.1", "api"], { url: "http://moved.example/v1" })
      expect(decodes(fragment)).toBe(false)

      const complete = documentAt(["models", "holo3.1", "api"], {
        type: "native",
        url: "http://moved.example/v1",
        settings: {},
      })
      yield* ConfigStoreWrite.apply(Schema.decodeUnknownSync(Config.Info)(complete))
      const stored = (yield* ConfigStoreWrite.overlay({})) as {
        models: Record<string, { api?: { url?: string } }>
      }
      expect(stored.models["holo3.1"]!.api!.url).toBe("http://moved.example/v1")
    }).pipe(Effect.provide(stores)),
  )
})
