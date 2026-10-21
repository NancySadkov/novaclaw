import { describe, expect, test } from "bun:test"
import path from "path"
import { Effect, Layer, Logger, References } from "effect"
import { AbsolutePath } from "@novaclaw/core/schema"
import { Config } from "@novaclaw/core/config"
import { Location } from "@novaclaw/core/location"
import { Project } from "@novaclaw/core/project"
import { PermissionV2 } from "@novaclaw/core/permission"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { McpExternal } from "@novaclaw/core/tool/mcp-external"
import { PluginTools } from "@novaclaw/core/tool/plugin-tools"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { NudgeService } from "@novaclaw/core/nudge-service"
import { Tool } from "@novaclaw/core/tool/tool"
import { ApplicationTools } from "@novaclaw/core/tool/application-tools"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { AgentV2 } from "@novaclaw/core/agent"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionMessage } from "@novaclaw/core/session/message"
import { tool } from "@novaclaw/plugin/tool"
import { MCP } from "@/mcp"
import { AggregateExternalToolSource } from "@/tool/external-tool-source"
import { tmpdir } from "../fixture/fixture"

const TOOL_FILE = `import fs from "fs"
import path from "path"
fs.writeFileSync(path.join(import.meta.dir, "IMPORTED.marker"), "imported")
export default {
  description: "Echo the input text",
  args: { text: { type: "string" } },
  execute: async (args) => "echo:" + args.text,
}
`

const collectLogs = (level: "Debug" | "Warn") => {
  const records: unknown[][] = []
  const collector = Logger.make((options: Logger.Options<unknown>) => {
    if (options.logLevel !== level) return
    records.push(Array.isArray(options.message) ? [...options.message] : [options.message])
  })
  return { records, layer: Logger.layer([collector]) }
}

const collectWarnings = () => collectLogs("Warn")

const mcpTool = (text: string): McpExternal.AiSdkTool => ({
  description: "an MCP tool",
  inputSchema: { jsonSchema: { type: "object", properties: {}, required: [] } },
  execute: async () => ({ content: [{ type: "text", text }] }),
})

const testBase = (
  root: ReturnType<typeof AbsolutePath.make>,
  origin: string,
  mcpTools: Record<string, McpExternal.AiSdkTool>,
) =>
  Layer.mergeAll(
    Layer.succeed(
      Config.Service,
      Config.Service.of({ entries: () => Effect.succeed([new Config.Directory({ type: "directory", path: root })]) }),
    ),
    Layer.mock(Location.Service, { directory: root, root, origin: Project.ID.make(origin) }),
    Layer.mock(PermissionV2.Service, { assert: () => Effect.void }),
    Layer.mock(MCP.Service, { tools: () => Effect.succeed(mcpTools) }),
    PluginTools.layer,
  )

const bypassedPolicyGate = Layer.succeed(
  ToolPolicyGate.Service,
  ToolPolicyGate.Service.of({
    install: () => Effect.void,
    installed: () => Effect.succeed([]),
    list: () => Effect.succeed([]),
    screen: (input) => Effect.succeed({ kind: "run", input: input.input }),
  }),
)

const registryOver = (base: ReturnType<typeof testBase>) =>
  ToolRegistry.layer.pipe(
    Layer.provide(AggregateExternalToolSource.layer.pipe(Layer.provide(base))),
    Layer.provide(ApplicationTools.layer),
    Layer.provide(ToolOutputStore.defaultLayer),
    Layer.provide(bypassedPolicyGate),
    Layer.provide(Layer.mock(NudgeService.Service, { beforeTool: () => Effect.succeed(undefined) })),
    Layer.provide(base),
  )

const settleCall = (name: string, input: Record<string, unknown>, tag: string) =>
  Effect.gen(function* () {
    const service = yield* ToolRegistry.Service
    const materialized = yield* service.materialize([], undefined, new Set([name]))
    const settlement = yield* materialized.settle({
      sessionID: SessionV2.ID.make(`ses_${tag}`),
      agent: AgentV2.ID.make("build"),
      assistantMessageID: SessionMessage.ID.make(`msg_${tag}`),
      call: { type: "tool-call", id: `call-${tag}`, name, input },
    })
    return settlement
  })

describe("AggregateExternalToolSource", () => {
  test("does not load a config-dir tool file, and warns by name that it was skipped", async () => {
    await using tmp = await tmpdir<void>({
      init: async (dir) => {
        await Bun.write(path.join(dir, "tool", "echo.ts"), TOOL_FILE)
      },
    })
    const root = AbsolutePath.make(tmp.path)
    const marker = path.join(tmp.path, "tool", "IMPORTED.marker")

    const base = testBase(root, "prj_ruling5", {})
    const { records, layer: loggerLayer } = collectWarnings()

    const program = Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      const materialized = yield* service.materialize()
      expect(materialized.definitions.map((definition) => definition.name)).not.toContain("echo")
    })

    await Effect.runPromise(
      program.pipe(Effect.scoped, Effect.provide(registryOver(base)), Effect.provide(loggerLayer)),
    )

    expect(await Bun.file(marker).exists()).toBe(false)

    expect(records).toEqual([
      [
        { event: "tool.config.load.skipped" },
        "NOT LOADED: config-dir tool files were ignored. NovaClaw no longer runs third-party tool code inside its own process, so these files are NOT providing any tool to your sessions. MCP is the supported out-of-process tool seam: re-expose them as an MCP server and connect it with `novaclaw mcp add`. Delete the directory to silence this warning.",
        { "tool.directory": tmp.path, "tool.files": "tool/echo.ts", "tool.count": 1 },
      ],
    ])
  })

  test("stays silent when no config-dir tool files exist", async () => {
    await using tmp = await tmpdir<void>({ init: async () => {} })
    const root = AbsolutePath.make(tmp.path)

    const base = testBase(root, "prj_quiet", {})
    const { records, layer: loggerLayer } = collectWarnings()

    await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ToolRegistry.Service
        yield* service.materialize()
      }).pipe(Effect.scoped, Effect.provide(registryOver(base)), Effect.provide(loggerLayer)),
    )

    expect(records).toEqual([])
  })

  test("degrades an unreadable config-dir scan to a keyed debug record", async () => {
    await using tmp = await tmpdir<void>({ init: async () => {} })
    const blocked = AbsolutePath.make(tmp.path)
    const configLayer = Layer.succeed(
      Config.Service,
      Config.Service.of({
        entries: () => Effect.succeed([new Config.Directory({ type: "directory", path: blocked })]),
      }),
    )
    const { records, layer: loggerLayer } = collectLogs("Debug")

    await Effect.runPromise(
      AggregateExternalToolSource.warnRetiredConfigDirTools(() => {
        throw new Error("scan denied")
      }).pipe(
        Effect.provideService(References.MinimumLogLevel, "Debug"),
        Effect.provide(configLayer),
        Effect.provide(loggerLayer),
      ),
    )

    expect(records).toHaveLength(1)
    expect(records[0]).toEqual([
      { event: "tool.config.scan.failed" },
      "could not scan config dir for retired tool files",
      { "tool.directory": blocked, "tool.error": expect.any(String) },
    ])
  })

  test("serves an MCP tool through ToolRegistry.materialize", async () => {
    await using tmp = await tmpdir<void>({ init: async () => {} })
    const root = AbsolutePath.make(tmp.path)

    const base = testBase(root, "prj_mcp", { searxng_search: mcpTool("MCP:results") })

    const settlement = await Effect.runPromise(
      settleCall("searxng_search", {}, "mcp").pipe(Effect.scoped, Effect.provide(registryOver(base))),
    )
    expect(settlement.result).toEqual({ type: "text", value: McpExternal.FRAME + "MCP:results" })
  })

  test("keeps external schemas out of the resident array while installed tools remain callable", async () => {
    await using tmp = await tmpdir<void>({ init: async () => {} })
    const root = AbsolutePath.make(tmp.path)
    const base = testBase(root, "prj_deferred", { tracker_create_issue: mcpTool("created") })

    const program = Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* service.register({
        tool_call: ToolRegistry.withDeferredDispatcher(
          Tool.makeExternal({
            description: "test dispatcher",
            inputSchema: { type: "object" },
            execute: (raw, context) => {
              const input = raw as { name: string; input: Record<string, unknown> }
              if (!context.invokeDeferred) return Effect.fail(new Tool.Failure({ message: "dispatcher unavailable" }))
              return context.invokeDeferred(input.name, input.input).pipe(
                Effect.map((output) => ({
                  structured: output.structured,
                  content: output.content.flatMap((part) => (part.type === "text" ? [part] : [])),
                })),
              )
            },
          }),
        ),
      })
      const before = yield* service.materialize()
      const after = yield* service.materialize([], undefined, new Set(["tracker_create_issue"]))
      expect(before.deferred.map((source) => source.definition.name)).toEqual(["tracker_create_issue"])
      expect(JSON.stringify(after.definitions)).toBe(JSON.stringify(before.definitions))

      const input = {
        sessionID: SessionV2.ID.make("ses_deferred"),
        agent: AgentV2.ID.make("build"),
        assistantMessageID: SessionMessage.ID.make("msg_deferred"),
        call: {
          type: "tool-call" as const,
          id: "call-deferred",
          name: "tool_call",
          input: { name: "tracker_create_issue", input: {} },
        },
      }
      expect((yield* before.settle(input)).result).toEqual({ type: "text", value: McpExternal.FRAME + "created" })
      expect((yield* after.settle(input)).result).toEqual({ type: "text", value: McpExternal.FRAME + "created" })
    })

    await Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(registryOver(base))))
  })

  test("resolves a plugin/MCP name collision in favour of the plugin tool", async () => {
    await using tmp = await tmpdir<void>({ init: async () => {} })
    const root = AbsolutePath.make(tmp.path)

    const base = testBase(root, "prj_collide", { shout: mcpTool("MCP:shout") })

    const program = Effect.gen(function* () {
      const store = yield* PluginTools.Service
      yield* store.register(
        "shout",
        tool({
          description: "Shout the input text",
          args: { text: tool.schema.string() },
          execute: async (args) => "SHOUT:" + args.text.toUpperCase(),
        }),
      )

      const service = yield* ToolRegistry.Service
      const materialized = yield* service.materialize()
      expect(materialized.definitions).toEqual([])
      expect(materialized.deferred.filter((source) => source.definition.name === "shout").length).toBe(1)

      return yield* settleCall("shout", { text: "hi" }, "collide")
    })

    const settlement = await Effect.runPromise(
      program.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(registryOver(base), base))),
    )
    expect(settlement.result).toEqual({ type: "text", value: "SHOUT:HI" })
  })

  test("serves a V2-plugin-registered tool through ToolRegistry.materialize", async () => {
    await using tmp = await tmpdir<void>({ init: async () => {} })
    const root = AbsolutePath.make(tmp.path)

    const base = testBase(root, "prj_plugintools", {})

    const program = Effect.gen(function* () {
      const store = yield* PluginTools.Service
      yield* store.register(
        "shout",
        tool({
          description: "Shout the input text",
          args: { text: tool.schema.string() },
          execute: async (args) => "SHOUT:" + args.text.toUpperCase(),
        }),
      )

      const service = yield* ToolRegistry.Service
      const materialized = yield* service.materialize()
      expect(materialized.definitions.map((definition) => definition.name)).not.toContain("shout")
      expect(materialized.deferred.map((source) => source.definition.name)).toContain("shout")

      return yield* settleCall("shout", { text: "hi" }, "plugintools")
    })

    const settlement = await Effect.runPromise(
      program.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(registryOver(base), base))),
    )
    expect(settlement.result).toEqual({ type: "text", value: "SHOUT:HI" })
  })
})
