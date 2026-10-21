export * as AggregateExternalToolSource from "./external-tool-source"

import { Effect, JsonSchema, Layer } from "effect"
import { ExternalToolSource } from "@novaclaw/core/tool/external-tool-source"
import { PluginTools } from "@novaclaw/core/tool/plugin-tools"
import { Tool } from "@novaclaw/core/tool/tool"
import { Config } from "@novaclaw/core/config"
import { Location } from "@novaclaw/core/location"
import { PermissionV2 } from "@novaclaw/core/permission"
import { Glob } from "@novaclaw/core/util/glob"
import { makeLocationNode } from "@novaclaw/core/effect/app-node"
import { type ToolContext as PluginToolContext, type ToolDefinition } from "@novaclaw/plugin/tool"
import { Log } from "@novaclaw/schema/log"
import path from "path"
import { MCP } from "@/mcp"
import { McpExternalToolSource } from "@/mcp/external-tool-source"
import { pluginToolSchema } from "./plugin-schema"


const NEVER_ABORT = new AbortController().signal

export type DefinitionAdapter = (name: string, definition: ToolDefinition) => Tool.AnyTool

export const makeDefinitionAdapter: Effect.Effect<DefinitionAdapter, never, Location.Service | PermissionV2.Service> =
  Effect.gen(function* () {
    const location = yield* Location.Service
    const permission = yield* PermissionV2.Service

    const fromDefinition = (name: string, def: ToolDefinition): Tool.AnyTool =>
      Tool.makeExternal({
        description: def.description,
        inputSchema: pluginToolSchema(def).jsonSchema as unknown as JsonSchema.JsonSchema,
        execute: (input, context) =>
          Effect.gen(function* () {
            yield* permission
              .assert({
                sessionID: context.sessionID,
                action: name,
                resources: ["*"],
                save: ["*"],
                source: { type: "tool", messageID: context.assistantMessageID, callID: context.toolCallID },
                agent: context.agent,
              })
              .pipe(
                Effect.mapError(
                  (error) =>
                    new Tool.Failure({
                      message:
                        PermissionV2.denialMessage(error) ??
                        `Permission check failed for tool '${name}': ${String(error)}`,
                    }),
                ),
              )
            const { zodParams } = pluginToolSchema(def)
            if (zodParams) {
              const parsed = zodParams.safeParse(input)
              if (!parsed.success)
                return yield* Effect.fail(new Tool.Failure({ message: `Invalid tool input: ${parsed.error.message}` }))
            }
            const pluginCtx: PluginToolContext = {
              sessionID: context.sessionID,
              messageID: context.assistantMessageID,
              agent: context.agent,
              directory: location.directory,
              worktree: location.directory,
              abort: NEVER_ABORT,
              metadata: () => {},
              ask: async () => {},
            }
            const result = yield* Effect.tryPromise({
              try: () => def.execute(input as Parameters<typeof def.execute>[0], pluginCtx),
              catch: (error) => new Tool.Failure({ message: error instanceof Error ? error.message : String(error) }),
            })
            const output = typeof result === "string" ? result : result.output
            const title = typeof result === "string" ? "" : (result.title ?? "")
            const metadata = typeof result === "string" ? {} : (result.metadata ?? {})
            return { structured: { title, output, metadata }, content: [{ type: "text" as const, text: output }] }
          }),
      })

    return fromDefinition
  })

export const RETIRED_CONFIG_DIR_TOOL_GLOB = "{tool,tools}/*.{js,ts}"

type RetiredToolScanner = (
  pattern: string,
  options: { cwd: string; absolute: true; dot: true; symlink: true },
) => string[]

export const warnRetiredConfigDirTools = (scan: RetiredToolScanner = Glob.scanSync) =>
  Effect.gen(function* () {
    const config = yield* Config.Service
    const dirs = (yield* config.entries()).flatMap((entry) => (entry.type === "directory" ? [entry.path] : []))
    for (const dir of dirs) {
      const matches = yield* Effect.try({
        try: () => scan(RETIRED_CONFIG_DIR_TOOL_GLOB, { cwd: dir, absolute: true, dot: true, symlink: true }),
        catch: (error) => error,
      }).pipe(
        Effect.catch((error) =>
          Log.event("tool.config.scan.failed", {
            "tool.directory": dir,
            "tool.error": Log.fault(error),
          }).pipe(Effect.as([] as string[])),
        ),
      )
      if (matches.length === 0) continue
      const names = matches.map((match) => path.relative(dir, match).replaceAll("\\", "/")).sort()
      yield* Log.event("tool.config.load.skipped", {
        "tool.directory": dir,
        "tool.files": names.join(", "),
        "tool.count": names.length,
      })
    }
  })

export const makePluginRegistered = Effect.gen(function* () {
  const pluginTools = yield* PluginTools.Service
  const fromDefinition = yield* makeDefinitionAdapter
  const cache = new WeakMap<object, ExternalToolSource.Entry>()

  return ExternalToolSource.Service.of({
    entries: () =>
      Effect.map(pluginTools.entries(), (source) => {
        const entries = new Map<string, ExternalToolSource.Entry>()
        for (const [name, item] of source) {
          const cached = cache.get(item.identity)
          const entry = cached ?? { identity: item.identity, tool: fromDefinition(name, item.definition) }
          if (!cached) cache.set(item.identity, entry)
          entries.set(name, entry)
        }
        return entries
      }),
  })
})

export const layer = Layer.effect(
  ExternalToolSource.Service,
  Effect.gen(function* () {
    yield* warnRetiredConfigDirTools()
    const mcp = yield* McpExternalToolSource.make
    const plugin = yield* makePluginRegistered
    return ExternalToolSource.Service.of({
      entries: () =>
        Effect.gen(function* () {
          const merged = new Map<string, ExternalToolSource.Entry>(yield* mcp.entries())
          for (const [name, entry] of yield* plugin.entries()) merged.set(name, entry)
          return merged
        }),
    })
  }),
)

export const node = makeLocationNode({
  service: ExternalToolSource.Service,
  layer,
  deps: [MCP.node, Location.node, PermissionV2.node, Config.node, PluginTools.node],
})
