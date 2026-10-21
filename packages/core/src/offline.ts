import fs from "fs"
import path from "path"
import { Context, Effect, Layer } from "effect"
import { HttpClient, HttpClientError } from "effect/unstable/http"
import { EgressBlocked } from "@novaclaw/llm"
import { Log } from "@novaclaw/schema/log"
import { parse } from "jsonc-parser"
import { readRowsSync } from "#sqlite"
import { DatabasePath } from "./database/db-path"
import { Global } from "./global"
import { makeGlobalNode } from "./effect/app-node"
import {
  currentPolicy,
  disabledPolicy,
  publish,
  publishBuild,
  resetPolicy as resetPolicyState,
  serviceBuilds,
  type Policy,
} from "./offline-state"

export { currentPolicy, disabledPolicy, serviceBuilds }
export type { Policy } from "./offline-state"

const normalizeHost = (host: string) =>
  host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")

export function isLoopbackHost(host: string): boolean {
  const normalized = normalizeHost(host)
  return normalized === "localhost" || normalized === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)
}

export function hostFromUrl(url: string): string | undefined {
  try {
    return normalizeHost(new URL(url).hostname)
  } catch {
    return undefined
  }
}

export function parseAllowList(value: string | undefined): string[] {
  if (!value) return []
  return value
    .split(",")
    .map((entry) => normalizeHost(entry))
    .filter((entry) => entry.length > 0)
}

function modelHost(entry: unknown): string | undefined {
  const own = (entry as { url?: unknown } | undefined)?.url
  if (typeof own === "string") return hostFromUrl(own)
  const nested = (entry as { api?: { url?: unknown } } | undefined)?.api?.url
  return typeof nested === "string" ? hostFromUrl(nested) : undefined
}

function groupHost(layer: unknown): string | undefined {
  const url = (layer as { api?: { url?: unknown } } | undefined)?.api?.url
  return typeof url === "string" ? hostFromUrl(url) : undefined
}

export function providerHostsFromConfig(config: unknown): string[] {
  const models = (config as { models?: Record<string, unknown> } | undefined)?.models
  if (!models || typeof models !== "object") return []
  const hosts: string[] = []
  for (const entry of Object.values(models)) {
    const host = modelHost(entry)
    if (host) hosts.push(host)
  }
  return hosts
}

export type Verdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly host: string; readonly message: string }

export function checkUrl(url: string, policy: Policy): Verdict {
  if (!policy.enabled) return { allowed: true }
  const host = hostFromUrl(url)
  if (host === undefined) return { allowed: true }
  if (isLoopbackHost(host)) return { allowed: true }
  if (policy.allowedHosts.has(host)) return { allowed: true }
  const allowed = policy.allowedHosts.size ? [...policy.allowedHosts].sort().join(", ") : "none"
  return {
    allowed: false,
    host,
    message:
      `Offline mode: request to host '${host}' blocked (fail-closed). ` +
      `Only loopback and the configured model-provider hosts are reachable (allowed: ${allowed}). ` +
      `To allow it: add the provider globally (Settings → Models), extend NOVACLAW_OFFLINE_ALLOW ` +
      `(comma-separated hosts), or turn offline mode off.`,
  }
}

const truthy = (value: string | undefined) => value === "true" || value === "1"

const CONFIG_NAMES = ["config.json", "novaclaw.jsonc"]

function readGlobalConfig(configDir: string): unknown {
  for (const name of CONFIG_NAMES) {
    try {
      const text = fs.readFileSync(path.join(configDir, name), "utf8")
      const parsed: unknown = parse(text, [], { allowTrailingComma: true })
      if (parsed && typeof parsed === "object") return parsed
    } catch {
      // missing/unreadable file → try the next name
    }
  }
  return undefined
}

export function readStorePolicy(
  dbFile: string,
): { readonly offline: boolean; readonly providerHosts: string[] } | undefined {
  const settings = readRowsSync(dbFile, "SELECT key, value FROM runtime_setting")
  const providers = readRowsSync(dbFile, "SELECT layers FROM catalog_provider")
  if ((settings === undefined || settings.length === 0) && (providers === undefined || providers.length === 0))
    return undefined
  const parseJson = (value: unknown): unknown => {
    if (typeof value !== "string") return value
    try {
      return JSON.parse(value)
    } catch {
      return undefined
    }
  }
  const offlineRow = settings?.find((row) => row.key === "offline")
  const hosts: string[] = []
  for (const row of providers ?? []) {
    const layers = parseJson(row.layers)
    if (!Array.isArray(layers)) continue
    for (const layer of layers) {
      const host = groupHost(layer)
      if (host) hosts.push(host)
    }
  }
  return { offline: offlineRow !== undefined && parseJson(offlineRow.value) === true, providerHosts: hosts }
}

export interface PolicySource {
  readonly configDir: string
  readonly env?: Record<string, string | undefined>
  readonly dbFile?: string
}

export function loadPolicy(input: PolicySource): Policy {
  const env = input.env ?? process.env
  const store = readStorePolicy(input.dbFile ?? DatabasePath.path())
  const config = store === undefined ? readGlobalConfig(input.configDir) : undefined
  const fromConfig = (config as { offline?: unknown } | undefined)?.offline === true
  const enabled = truthy(env["NOVACLAW_OFFLINE"]) || (store !== undefined ? store.offline : fromConfig)
  if (!enabled) return disabledPolicy
  const hosts = store !== undefined ? store.providerHosts : providerHostsFromConfig(config)
  const allowedHosts = new Set([...hosts, ...parseAllowList(env["NOVACLAW_OFFLINE_ALLOW"])])
  return { enabled, allowedHosts }
}


let liveSource: PolicySource | undefined

function installPolicy(source: PolicySource): Policy {
  const policy = loadPolicy(source)
  liveSource = source
  return policy
}

export function reload(): Policy {
  if (liveSource === undefined) return disabledPolicy
  const policy = installPolicy(liveSource)
  publish(policy)
  return policy
}

export function resetPolicy(): void {
  liveSource = undefined
  resetPolicyState()
}


export const PROXY_SINK = "http://127.0.0.1:9"

export function noProxyList(policy: Policy): string {
  return ["localhost", "127.0.0.1", "::1", ...[...policy.allowedHosts].sort()].join(",")
}

export function egressEnv(policy: Policy): Record<string, string> | undefined {
  if (!policy.enabled) return undefined
  const noProxy = noProxyList(policy)
  return {
    HTTP_PROXY: PROXY_SINK,
    HTTPS_PROXY: PROXY_SINK,
    ALL_PROXY: PROXY_SINK,
    NO_PROXY: noProxy,
    http_proxy: PROXY_SINK,
    https_proxy: PROXY_SINK,
    all_proxy: PROXY_SINK,
    no_proxy: noProxy,
    PIP_PROXY: PROXY_SINK,
  }
}

export interface LayerStatus {
  readonly layer: number
  readonly name: string
  readonly active: boolean
  readonly detail?: string
}

export function layerManifest(policy: Policy): {
  readonly enabled: boolean
  readonly active: number
  readonly total: number
  readonly layers: readonly LayerStatus[]
} {
  const on = policy.enabled
  const layers: LayerStatus[] = [
    {
      layer: 1,
      name: "HttpClient chokepoint",
      active: on,
      detail: "shared Effect HttpClient (LLM, webfetch, probe, share)",
    },
    {
      layer: 2,
      name: "provider-host allowlist",
      active: on,
      detail: on ? `${policy.allowedHosts.size} host(s) + loopback` : undefined,
    },
    {
      layer: 3,
      name: "MCP transport",
      active: on,
      detail: "MCP servers ride the chokepoint or their own Offline check",
    },
    { layer: 4, name: "share/sync egress", active: on, detail: "share URLs ride the chokepoint" },
    { layer: 5, name: "LAN services", active: on, detail: "loopback and explicitly allowed service hosts only" },
    { layer: 6, name: "npm installs", active: on, detail: "package fetches fail closed (pre-provision or mirror)" },
    {
      layer: 7,
      name: "process egress guard",
      active: false,
      detail: on
        ? "Proxy hints are on. Programs can ignore them; OS-enforced confinement is not established by Offline mode."
        : "OS-enforced process confinement is not established by Offline mode.",
    },
  ]
  return { enabled: on, active: layers.filter((layer) => layer.active).length, total: layers.length, layers }
}

export interface Interface {
  readonly policy: Policy
  readonly check: (url: string) => Verdict
  readonly egressEnv: () => Record<string, string> | undefined
  readonly manifest: () => ReturnType<typeof layerManifest>
  // No `reload` member, deliberately. Refreshing is a MODULE function (`Offline.reload`), because
  // the one caller that needs it — the config write path — has no `Offline.Service` in context,
  // and because a service holder never needs it: every member above reads the live ref already.
  // (A non-effectful member would also be REQUIRED, not optional, in `Layer.mock`'s
  // `PartialEffectful`, so adding one would break every existing Offline mock for nothing.)
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/Offline") {}

const makeService = (source: PolicySource) =>
  Effect.gen(function* () {
    const policy = installPolicy(source)
    publishBuild(policy)
    if (policy.enabled)
      yield* Log.event("offline.policy.activate", {
        "offline.policy.hosts": [...policy.allowedHosts],
      })
    return Service.of({
      get policy() {
        return currentPolicy()
      },
      check: (url) => checkUrl(url, currentPolicy()),
      egressEnv: () => egressEnv(currentPolicy()),
      manifest: () => layerManifest(currentPolicy()),
    })
  })

export const layerWith = (source: PolicySource) => Layer.effect(Service, makeService(source))

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const global = yield* Global.Service
    return yield* makeService({ configDir: global.config })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Global.node] })

export function guard(client: HttpClient.HttpClient, offline: Interface): HttpClient.HttpClient {
  return HttpClient.transform(client, (effect, request) => {
    const verdict = offline.check(request.url)
    if (verdict.allowed) return effect
    return Log.event("offline.request.blocked", {
      "offline.request.url": request.url,
      "offline.request.host": verdict.host,
    }).pipe(
      Effect.andThen(
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.InvalidUrlError({
              request,
              description: verdict.message,
              cause: new EgressBlocked(verdict.host, verdict.message),
            }),
          }),
        ),
      ),
    )
  })
}

export * as Offline from "./offline"
