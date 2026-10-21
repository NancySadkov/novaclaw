import { Config as ConfigV2 } from "@novaclaw/core/config"
import { Effect } from "effect"
import type { HttpServerRequest } from "effect/unstable/http"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery } from "../middleware/workspace-routing"
import { described } from "./metadata"
import { Log } from "@novaclaw/schema/log"

const root = "/config"

export const UNKNOWN_CONFIG_KEY_KIND = "unknown-config-key"

export const CONFIG_WRITE_REFUSED_KIND = "config-write-refused"

export const NULL_CONFIG_VALUE_KIND = "null-config-value"

const MAX_NAMED_KEYS = 10
const MAX_KEY_CHARS = 80

let declared: ReadonlySet<string> | undefined
const declaredConfigKeys = (): ReadonlySet<string> => (declared ??= new Set(Object.keys(ConfigV2.Info.fields)))

export const unknownConfigKeys = (body: unknown): string[] => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return []
  const known = declaredConfigKeys()
  return Object.keys(body).filter((key) => !known.has(key))
}

const showKey = (key: string) => JSON.stringify(key.length <= MAX_KEY_CHARS ? key : `${key.slice(0, MAX_KEY_CHARS)}…`)

export const rejectUnknownConfigKeys = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const text = yield* Effect.orDie(request.text)
    let body: unknown
    try {
      body = JSON.parse(text === "" ? "{}" : text)
    } catch {
      return
    }
    const unknown = unknownConfigKeys(body)
    if (unknown.length === 0) return

    const named = unknown.slice(0, MAX_NAMED_KEYS)
    const hidden = unknown.length - named.length
    const list = named.map(showKey).join(", ") + (hidden > 0 ? `, …and ${hidden} more` : "")
    const plural = unknown.length === 1 ? "it" : "them"
    yield* Log.event("config.patch.key.unknown", { "config.keys": named, "config.hidden": hidden })
    yield* Effect.fail(
      new InvalidRequestError({
        kind: UNKNOWN_CONFIG_KEY_KIND,
        field: named[0],
        message:
          `unknown config key: ${list}. Nothing was written — the whole patch was refused rather ` +
          `than answer 200 for a key that would vanish. Re-send the patch without ${plural}, or ` +
          `GET ${root} for the keys this instance accepts.`,
      }),
    )
  })

export const nullConfigPaths = (body: unknown, prefix: ReadonlyArray<string> = []): string[][] => {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return []
  const found: string[][] = []
  for (const [key, value] of Object.entries(body)) {
    if (value === null) found.push([...prefix, key])
    else found.push(...nullConfigPaths(value, [...prefix, key]))
  }
  return found
}

export const rejectNullConfigValues = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const text = yield* Effect.orDie(request.text)
    let body: unknown
    try {
      body = JSON.parse(text === "" ? "{}" : text)
    } catch {
      return
    }
    const nulls = nullConfigPaths(body)
    if (nulls.length === 0) return

    const named = nulls.slice(0, MAX_NAMED_KEYS)
    const hidden = nulls.length - named.length
    const list = named.map((path) => showKey(path.join("."))).join(", ") + (hidden > 0 ? `, …and ${hidden} more` : "")
    yield* Log.event("config.patch.value.null", { "config.keys": named.map((path) => path.join(".")), "config.hidden": hidden })
    yield* Effect.fail(
      new InvalidRequestError({
        kind: NULL_CONFIG_VALUE_KIND,
        field: named[0]?.join("."),
        message:
          `null config value at: ${list}. Nothing was written. \`null\` is not a deletion here — on ` +
          `the wire it decodes as "key absent", so this patch would have answered 200 and changed ` +
          `nothing. To DELETE, POST /api/config/remove with segment arrays, e.g. ` +
          `{"paths":[${JSON.stringify(named[0] ?? [])}]}. To SET a value, send the value.`,
      }),
    )
  })

export const ConfigApi = HttpApi.make("config")
  .add(
    HttpApiGroup.make("config")
      .add(
        HttpApiEndpoint.get("get", root, {
          query: WorkspaceRoutingQuery,
          success: described(ConfigV2.Info, "Get config info"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "config.get",
            summary: "Get configuration",
            description: "Retrieve the current NovaClaw configuration settings and preferences.",
          }),
        ),
        HttpApiEndpoint.patch("update", root, {
          query: WorkspaceRoutingQuery,
          payload: ConfigV2.Info,
          success: described(ConfigV2.Info, "Successfully updated config"),
          error: HttpApiError.BadRequest,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "config.update",
            summary: "Update configuration",
            description: "Update NovaClaw configuration settings and preferences.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "config",
          description: "Experimental HttpApi config routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "novaclaw experimental HttpApi",
      version: "0.0.1",
      description: "Experimental HttpApi surface for selected instance routes.",
    }),
  )
