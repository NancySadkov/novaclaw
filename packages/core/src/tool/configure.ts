export * as ConfigureTool from "./configure"

import { ToolFailure } from "@novaclaw/llm"
import { Cause, Effect, Exit, Layer, Schema, SchemaIssue } from "effect"
import { AgentConfigStore } from "../agent-config-store"
import { CatalogStore } from "../catalog-store"
import { CommandConfigStore } from "../command-config-store"
import { Config } from "../config"
import { ConfigProjection } from "../config-projection"
import { ConfigStoreWrite } from "../config-store-write"
import { KEY_TIERS, REDACTED, TIER_ACTION, TIERS, tierOf, type Tier } from "../config-tier"
import { Database } from "../database/database"
import { makeLocationNode } from "../effect/app-node"
import { CapabilityRegistry } from "../effect/capability-registry"
import { PermissionV2 } from "../permission"
import { ReferenceConfigStore } from "../reference-config-store"
import { SettingsConfigStore } from "../settings-config-store"
import { SessionScheduler } from "../session/scheduler"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "configure"


export { KEY_TIERS, REDACTED, TIER_ACTION, TIERS, tierOf, type Tier }

export const configKeys = (): string[] => Object.keys(Config.Info.fields)


const SECRET_FIELDS = new Set(["password", "token", "apikey", "api_key", "secret"])

export const redactSecrets = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redactSecrets)
  if (value === null || typeof value !== "object") return value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const lower = key.toLowerCase()
    if (typeof entry === "string" && SECRET_FIELDS.has(lower)) {
      out[key] = REDACTED
      continue
    }
    if (lower === "headers" && entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
      out[key] = Object.fromEntries(
        Object.entries(entry as Record<string, unknown>).map(([header, headerValue]) => [
          header,
          typeof headerValue === "string" ? REDACTED : redactSecrets(headerValue),
        ]),
      )
      continue
    }
    out[key] = redactSecrets(entry)
  }
  return out
}

const SURVEY_LIMIT = 400
const DETAIL_LIMIT = 8_000

const render = (value: unknown, limit: number): string => {
  if (value === undefined) return "(not set)"
  const text = JSON.stringify(value) ?? String(value)
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}… (truncated — ask for this key on its own: {"op":"read","keys":["…"]})`
}

export const formatRead = (input: {
  readonly keys: readonly string[]
  readonly values: Record<string, unknown>
  readonly filtered: boolean
}): string => {
  const limit = input.filtered ? DETAIL_LIMIT : SURVEY_LIMIT
  const lines = input.keys.map((key) => `${key} [${tierOf(key)}] = ${render(input.values[key], limit)}`)
  return [
    input.filtered
      ? "Requested configuration keys:"
      : `This instance's configuration — all ${input.keys.length} keys, with the privilege each write costs:`,
    ...lines,
    "",
    "operational = written without asking · consequential = one approval, per key · privileged = one approval, per key, and it cannot be pre-granted by a rule that covers consequential writes.",
    'Write with {"op":"set","config":{"<key>":<value>}}. Values MERGE (objects merge, arrays replace), so a null SETS null — delete with {"op":"remove","paths":[["<key>","<name>"]]}.',
  ].join("\n")
}

export const formatWrite = (input: {
  readonly requested: readonly string[]
  readonly consumed: ReadonlySet<string>
}): string => {
  const stored = input.requested.filter((key) => input.consumed.has(key))
  const discarded = input.requested.filter((key) => !input.consumed.has(key))
  return [
    stored.length > 0
      ? `Saved to this instance's configuration: ${stored.join(", ")}. It is live now — no restart.`
      : "Nothing was stored.",
    discarded.length > 0
      ? `Accepted and DISCARDED (this instance stores no value for ${discarded.join(", ")}, so nothing changed there).`
      : "",
    'Read it back with {"op":"read","keys":["' + (stored[0] ?? input.requested[0] ?? "model") + '"]}.',
  ]
    .filter(Boolean)
    .join("\n")
}

export const unknownKeyMessage = (unknown: readonly string[], known: readonly string[]): string =>
  `Nothing was written. ${unknown.length === 1 ? "This is not a configuration key" : "These are not configuration keys"}: ` +
  `${unknown.map((key) => `"${key}"`).join(", ")}. ` +
  `The keys this instance has are: ${[...known].sort().join(", ")}. ` +
  `Call {"op":"read"} to see them with their current values.`


const MAX_SCHEMA_DEPTH = 4
const DEFAULT_SCHEMA_DEPTH = 1

export const schemaDepth = (requested: number | undefined): number =>
  requested === undefined || !Number.isFinite(requested)
    ? DEFAULT_SCHEMA_DEPTH
    : Math.min(MAX_SCHEMA_DEPTH, Math.max(0, Math.trunc(requested)))

const SchemaOp = Schema.Struct({
  op: Schema.Literal("schema"),
  keys: Schema.Array(Schema.String)
    .pipe(Schema.optional)
    .annotate({
      description:
        'Configuration keys to describe in full, e.g. ["models","mcp"]. Omit to survey every key, one ' +
        "line each.",
    }),
  depth: Schema.Number.pipe(Schema.optional).annotate({
    description:
      "How many levels of nested fields to expand under each requested key. Default 1, maximum 4; a " +
      "larger value is clamped, not refused. Only meaningful together with `keys`.",
  }),
})

const ReadOp = Schema.Struct({
  op: Schema.Literal("read"),
  keys: Schema.Array(Schema.String).pipe(Schema.optional).annotate({
    description:
      'Configuration keys to show in full, e.g. ["models","model"]. Omit to survey every key (values abbreviated).',
  }),
})

const SetOp = Schema.Struct({
  op: Schema.Literal("set"),
  config: Schema.Record(Schema.String, Schema.Unknown).annotate({
    description:
      "A configuration patch: top-level configuration keys mapped to their new values, exactly the shape " +
      '`read` shows. Example: {"models":{"qwen":{"url":"http://192.168.1.5:8000/v1"}}}. ' +
      "Objects merge into what is stored; arrays replace wholesale. A key or a field this instance does " +
      "not have is refused and named, so read the key first if you are unsure of its shape.",
  }),
})

const RemoveOp = Schema.Struct({
  op: Schema.Literal("remove"),
  paths: Schema.Array(Schema.Array(Schema.String)).annotate({
    description:
      "Configuration locations to delete, each an ARRAY OF SEGMENTS (never a dotted string — config " +
      'ids contain dots and slashes). Examples: ["mcp","servers","filesystem"] removes one MCP server; ' +
      '["models","holo3.1"] removes one stale model and keeps its endpoint; ' +
      '["model"] clears the default model. Applied all-or-nothing: if any path names nothing, NOTHING ' +
      "is removed and the reply says which one.",
  }),
})

const RetryOp = Schema.Struct({
  op: Schema.Literal("retry"),
  capability: Schema.String.annotate({
    description:
      'The exact capability name from its unavailable notice, e.g. "messenger" or "schedule-scheduler". ' +
      "Retries one cached startup failure after its repair; it does not restart the instance.",
  }),
})

export const Input = Schema.Union([SchemaOp, ReadOp, SetOp, RemoveOp, RetryOp])

export const Output = Schema.Struct({
  op: Schema.Literals(["schema", "read", "set", "remove", "retry"]),
  message: Schema.String,
})
export type Output = typeof Output.Type

export const description =
  "Repair or change THIS instance's own configuration — provider endpoints, models, presets, and every " +
  "instance setting — without editing files or restarting. Ops: " +
  '{"op":"schema"} — every configuration key in one line: what it is and what changing it costs · ' +
  '{"op":"schema","keys":["models"],"depth":2} — one key\'s FIELDS: what each means, its legal ' +
  "values, and the exact shape a write must take · " +
  '{"op":"read"} — what this instance currently HOLDS, every key · ' +
  '{"op":"read","keys":["models"]} — one key\'s current value in full · ' +
  '{"op":"set","config":{"models":{"qwen":{"url":"http://192.168.1.5:8000/v1"}}}} — write · ' +
  '{"op":"remove","paths":[["mcp","servers","filesystem"]]} — DELETE. ' +
  '{"op":"retry","capability":"messenger"} — retry one cached capability failure after repairing it. ' +
  "ASK FOR THE SCHEMA BEFORE YOU WRITE A KEY YOU HAVE NOT WRITTEN BEFORE: `read` shows a VALUE and " +
  "shows nothing at all for a key that was never set, while `schema` always names the fields, says " +
  "which are required, and says whether a fragment is enough — some keys refuse a partial patch " +
  "outright, so a guessed fragment is rejected whole. A field name this instance does not have is " +
  "refused by name rather than quietly dropped. " +
  "Values MERGE into what is stored (objects merge, arrays replace wholesale), so `set` can never " +
  "remove anything — a null SETS null. Use `remove`, whose paths are ARRAYS OF SEGMENTS, never " +
  "dotted strings. Most writes ask the user first and say so before anything is stored; a write that " +
  "is refused changes nothing at all. Credentials are writable and never read back."

const failure = (message: string) => new ToolFailure({ message })

const DECODE_OPTIONS = { errors: "all", onExcessProperty: "error", propertyOrder: "original" } as const

const decodeReason = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause)
  if (Schema.isSchemaError(error)) {
    const issues = SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map((issue) => {
      const path = (issue.path ?? []).map((segment) => String(segment)).join(".")
      return path.length > 0 ? `${path}: ${issue.message}` : issue.message
    })
    if (issues.length > 0) return issues.join("; ")
  }
  return String(error)
}

export const decodePatch = (values: Record<string, unknown>): Effect.Effect<Config.Info, ToolFailure> =>
  Effect.suspend(() => {
    const whole = Schema.decodeUnknownExit(Config.Info)(values, DECODE_OPTIONS)
    if (Exit.isSuccess(whole)) return Effect.succeed(whole.value)
    const offenders: string[] = []
    for (const [key, value] of Object.entries(values)) {
      const one = Schema.decodeUnknownExit(Config.Info)({ [key]: value }, DECODE_OPTIONS)
      if (Exit.isFailure(one)) offenders.push(`"${key}" — ${decodeReason(one.cause)}`)
    }
    return Effect.fail(
      failure(
        `Nothing was written: the value does not fit the configuration schema. ${
          offenders.length > 0 ? offenders.join(" · ") : decodeReason(whole.cause)
        }. Call {"op":"read","keys":[…]} to see the shape this instance stores today.`,
      ),
    )
  })

export const metadata = { description, input: Input, output: Output } as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const permission = yield* PermissionV2.Service
    const capabilities = yield* CapabilityRegistry.Service
    const scheduler = yield* SessionScheduler.Service
    yield* ConfigStoreWrite.registerReload("devices", scheduler.refreshDevices)
    const stores = yield* Effect.context<
      | Database.Service
      | SettingsConfigStore.Service
      | CatalogStore.Service
      | AgentConfigStore.Service
      | CommandConfigStore.Service
      | ReferenceConfigStore.Service
    >()

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
            execute: (input, context) =>
              Effect.gen(function* () {
                const known = configKeys()

                if (input.op === "schema") {
                  const trimmed = input.keys?.map((key) => key.trim()).filter((key) => key.length > 0)
                  const requested = trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined
                  if (requested === undefined)
                    return {
                      op: "schema" as const,
                      message: [
                        ConfigProjection.renderOverview(),
                        'Ask for one key with {"op":"schema","keys":["models"],"depth":2} to see its fields, ' +
                          "their legal values and the shape a write to it must take. " +
                          '`schema` describes the SHAPE; {"op":"read"} shows what this instance currently HOLDS.',
                      ].join("\n"),
                    }
                  const unknown = requested.filter((key) => !known.includes(key))
                  if (unknown.length > 0) return yield* failure(unknownKeyMessage(unknown, known))
                  const depth = schemaDepth(input.depth)
                  return {
                    op: "schema" as const,
                    message: [
                      ...requested.map((key) => ConfigProjection.renderKey(key, depth)),
                      'From this tool the same delete is {"op":"remove","paths":[["<key>","<segment>"]]} — the ' +
                        'same segment arrays that line prints. Write with {"op":"set","config":{…}}, and read ' +
                        'the current value with {"op":"read","keys":[…]}.',
                    ].join("\n\n"),
                  }
                }

                if (input.op === "read") {
                  const trimmed = input.keys?.map((key) => key.trim()).filter((key) => key.length > 0)
                  const requested = trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined
                  if (requested !== undefined) {
                    const unknown = requested.filter((key) => !known.includes(key))
                    if (unknown.length > 0) return yield* failure(unknownKeyMessage(unknown, known))
                  }
                  const stored = yield* ConfigStoreWrite.overlay({}, "portable").pipe(Effect.provide(stores))
                  const values = ConfigProjection.redact(stored) as Record<string, unknown>
                  return {
                    op: "read" as const,
                    message: formatRead({
                      keys: requested ?? known,
                      values,
                      filtered: requested !== undefined,
                    }),
                  }
                }

                if (input.op === "retry") {
                  const capability = input.capability.trim()
                  if (capability.length === 0)
                    return yield* failure(
                      "Nothing was retried: `capability` was blank. Copy the exact name from the unavailable notice.",
                    )
                  const status = yield* capabilities
                    .retry(capability)
                    .pipe(
                      Effect.catchTag("CapabilityRegistry.NotFoundError", () =>
                        capabilities
                          .inspect()
                          .pipe(
                            Effect.flatMap((declared) =>
                              Effect.fail(
                                failure(
                                  `Nothing was retried: this instance has no capability named "${capability}". ` +
                                    (declared.length === 0
                                      ? "This graph declares no optional capabilities."
                                      : `Available capabilities: ${declared.map((entry) => entry.name).join(", ")}.`),
                                ),
                              ),
                            ),
                          ),
                      ),
                    )
                  if (status.state === "unavailable")
                    return {
                      op: "retry" as const,
                      message:
                        `Capability "${capability}" is still unavailable after retry: ${status.reason.summary}` +
                        (status.reason.repair?.length
                          ? ` Repairable settings: ${status.reason.repair.join(", ")}.`
                          : ""),
                    }
                  if (status.state === "idle")
                    return {
                      op: "retry" as const,
                      message: `Capability "${capability}" has no cached failure to retry and remains idle.`,
                    }
                  return {
                    op: "retry" as const,
                    message: `Capability "${capability}" is ${status.state} after retry.`,
                  }
                }

                if (input.op === "remove") {
                  const paths = input.paths.filter((path) => path.length > 0)
                  if (paths.length === 0)
                    return yield* failure(
                      "Nothing was removed: `paths` was empty. Name at least one location, e.g. " +
                        '{"op":"remove","paths":[["mcp","servers","filesystem"]]}.',
                    )
                  const targets = [...new Set(paths.map((path) => path[0]!))]
                  const unknown = targets.filter((key) => !known.includes(key))
                  if (unknown.length > 0) return yield* failure(unknownKeyMessage(unknown, known))
                  for (const tier of ["consequential", "privileged"] as const) {
                    const keys = targets.filter((key) => tierOf(key) === tier)
                    if (keys.length === 0) continue
                    yield* permission.assert({
                      action: TIER_ACTION[tier],
                      resources: keys,
                      save: keys,
                      metadata: { tier, paths: paths.filter((path) => keys.includes(path[0]!)) },
                      sessionID: context.sessionID,
                      agent: context.agent,
                      source: {
                        type: "tool" as const,
                        messageID: context.assistantMessageID,
                        callID: context.toolCallID,
                      },
                    })
                  }
                  const outcome = yield* ConfigStoreWrite.remove(paths).pipe(Effect.provide(stores), Effect.exit)
                  if (Exit.isFailure(outcome))
                    return yield* failure(`Nothing was removed. The kernel reported: ${decodeReason(outcome.cause)}`)
                  const cleared = outcome.value.cleared
                  return {
                    op: "remove" as const,
                    message: [
                      `Removed from this instance's configuration: ${paths
                        .map((path) => path.join(" → "))
                        .join(", ")}. It is live now — no restart.`,
                      cleared.length > 0
                        ? `Also cleared ${cleared.join(", ")}, which pointed at something just removed — a ` +
                          `default left dangling reads as configured and resolves to nothing. Set a new one.`
                        : "",
                      `Read it back with {"op":"read","keys":["${paths[0]![0]}"]}.`,
                    ]
                      .filter(Boolean)
                      .join("\n"),
                  }
                }

                const requested = Object.keys(input.config).filter((key) => input.config[key] !== undefined)
                if (requested.length === 0)
                  return yield* failure(
                    'Nothing was written: `config` was empty. Name at least one key, e.g. {"op":"set","config":{"offline":true}}.',
                  )
                const unknown = requested.filter((key) => !known.includes(key))
                if (unknown.length > 0) return yield* failure(unknownKeyMessage(unknown, known))

                const patch = yield* decodePatch(input.config)

                const source = {
                  type: "tool" as const,
                  messageID: context.assistantMessageID,
                  callID: context.toolCallID,
                }
                for (const tier of ["consequential", "privileged"] as const) {
                  const keys = requested.filter((key) => tierOf(key) === tier)
                  if (keys.length === 0) continue
                  yield* permission.assert({
                    action: TIER_ACTION[tier],
                    resources: keys,
                    save: keys,
                    metadata: { tier, values: Object.fromEntries(keys.map((key) => [key, input.config[key]])) },
                    sessionID: context.sessionID,
                    agent: context.agent,
                    source,
                  })
                }

                const exit = yield* ConfigStoreWrite.apply(patch).pipe(Effect.provide(stores), Effect.exit)
                if (Exit.isFailure(exit)) {
                  return yield* failure(
                    `The configure write did not finish cleanly. The kernel reported: ${decodeReason(exit.cause)}`,
                  )
                }
                return { op: "set" as const, message: formatWrite({ requested, consumed: exit.value }) }
              }).pipe(
                Effect.mapError((error) => {
                  if (error instanceof ToolFailure) return error
                  const nothing = {
                    schema: "Nothing was described.",
                    read: "Nothing was read.",
                    set: "Nothing was written.",
                    remove: "Nothing was removed.",
                    retry: "Nothing was retried.",
                  }[input.op]
                  const denial = PermissionV2.denialMessage(error)
                  if (denial) return failure(`${nothing} ${denial}`)
                  return failure(`configure failed: ${error instanceof Error ? error.message : String(error)}`)
                }),
              ),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/configure",
  layer,
  deps: [
    ToolRegistry.node,
    PermissionV2.node,
    Database.node,
    SettingsConfigStore.node,
    CatalogStore.node,
    AgentConfigStore.node,
    CommandConfigStore.node,
    ReferenceConfigStore.node,
    CapabilityRegistry.node,
    SessionScheduler.node,
  ],
})
