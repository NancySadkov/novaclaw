import { describe, expect, test } from "bun:test"
import { AgentV2 } from "@novaclaw/core/agent"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { Location } from "@novaclaw/core/location"
import { ModelV2 } from "@novaclaw/core/model"
import { Project } from "@novaclaw/core/project"
import { ProviderV2 } from "@novaclaw/core/provider"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionMessage } from "@novaclaw/core/session/message"
import { ToolCatalogue } from "@novaclaw/core/tool-catalogue"
import { ToolCatalogueStore } from "@novaclaw/core/tool-catalogue-store"
import { ToolDiscovery } from "@novaclaw/core/tool-discovery"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { ToolSearchTool } from "@novaclaw/core/tool/tool-search"
import { Tool } from "@novaclaw/core/tool/tool"
import { Tools } from "@novaclaw/core/tool/tools"
import { ToolDefinition } from "@novaclaw/llm"
import { DateTime, Effect, Layer, Schema } from "effect"
import { testEffect } from "./lib/effect"
import { bypassedPolicyGate } from "./lib/tool"



const HUGE = { maxBytes: 4_000_000, maxLines: 1_000_000 }

const inputSchema = { type: "object", properties: { path: { type: "string" } }, required: ["path"] }

const hit = (name: string, description: number): ToolCatalogueStore.SearchHit => ({
  name,
  server: "core",
  description: "d".repeat(description),
  inputSchema,
  arguments: [{ name: "path" }],
  score: -1,
})

const deferredSources: ReadonlyArray<ToolCatalogue.Source> = [
  {
    server: "tracker",
    definition: new ToolDefinition({
      name: "tracker_create_issue",
      description: "Create an issue in a repository",
      inputSchema: { type: "object", properties: { title: { type: "string" } } },
    }),
  },
]

async function search(hits: ReadonlyArray<ToolCatalogueStore.SearchHit>, limits: typeof HUGE) {
  let registered: Tool.AnyTool | undefined
  const root = AbsolutePath.make("/workspace")
  const dependencies = Layer.mergeAll(
    Layer.mock(Tools.Service, {
      register: (entries) => Effect.sync(() => void (registered = entries.tool_search)),
    }),
    Layer.mock(ToolCatalogueStore.Service, { replace: () => Effect.void, search: () => Effect.succeed(hits) }),
    Layer.mock(ToolRegistry.Service, { catalogue: () => Effect.succeed(deferredSources) }),
    Layer.mock(ToolOutputStore.Service, { limits: () => Effect.succeed(limits) }),
    Layer.mock(Location.Service, { directory: root, root, origin: Project.ID.make("prj_test") }),
  )
  await Effect.runPromise(Effect.scoped(Layer.build(ToolSearchTool.layer.pipe(Layer.provide(dependencies)))))
  if (!registered) throw new Error("tool_search did not register")
  const output = await Effect.runPromise(
    Tool.settle(
      registered,
      { type: "tool-call", id: "call_search", name: "tool_search", input: { query: "control the desktop" } },
      {
        sessionID: SessionV2.ID.make("ses_recovery"),
        agent: AgentV2.ID.make("build"),
        assistantMessageID: SessionMessage.ID.make("msg_recovery"),
        toolCallID: "call_search",
        deferredTools: deferredSources,
      },
    ),
  )
  return output.structured as ToolSearchTool.Output
}

const callableAfter = (structured: ToolSearchTool.Output) => [
  ...ToolDiscovery.discovered([
    SessionMessage.Assistant.make({
      id: SessionMessage.ID.make("msg_recovery"),
      type: "assistant",
      agent: "build",
      model: { id: ModelV2.ID.make("model"), providerID: ProviderV2.ID.make("provider") },
      content: [
        SessionMessage.AssistantTool.make({
          type: "tool",
          id: "call_search",
          name: "tool_search",
          state: SessionMessage.ToolStateCompleted.make({
            status: "completed",
            input: { query: "control the desktop" },
            content: [],
            structured,
          }),
          time: { created: DateTime.makeUnsafe(0), completed: DateTime.makeUnsafe(0) },
        }),
      ],
      time: { created: DateTime.makeUnsafe(0), completed: DateTime.makeUnsafe(0) },
    }),
  ]),
]

describe("tool_search never drops a hit in silence", () => {
  test("CONTROL: an under-budget search is unchanged — every hit, and no partial notice", async () => {
    const structured = await search([hit("computer", 40), hit("read-hex", 40), hit("todowrite", 40)], HUGE)
    expect(structured.kind).toBe(ToolDiscovery.RESULT_KIND)
    expect(structured.tools.map((tool) => tool.name)).toEqual(["computer", "read-hex", "todowrite"])
    expect(structured.message).toContain("These 3 complete schemas are now callable")
    expect(structured.message).not.toContain("PARTIAL")
    expect(callableAfter(structured)).toEqual(["computer", "read-hex", "todowrite"])
  })

  test("a hit it cannot carry is NAMED, and the result stops claiming an unqualified success", async () => {
    const alone = await search([hit("computer", 1_200)], HUGE)
    const limits = { maxBytes: Buffer.byteLength(ToolSearchTool.render(alone), "utf-8") + 600, maxLines: 1_000_000 }

    const structured = await search([hit("computer", 1_200), hit("read-hex", 1_200), hit("todowrite", 40)], limits)
    expect(structured.tools.map((tool) => tool.name)).toEqual(["computer"])
    expect(structured.message).toContain("PARTIAL")
    expect(structured.message).toContain("read-hex")
    expect(structured.message).toContain("todowrite")
    expect(structured.message).toContain("NOT callable")
    expect(callableAfter(structured)).toEqual(["computer"])
    expect(Buffer.byteLength(ToolSearchTool.render(structured), "utf-8")).toBeLessThanOrEqual(limits.maxBytes)
  })

  test("when the TOP-ranked hit will not fit, the refusal names it instead of quietly serving the rest", async () => {
    const structured = await search([hit("computer", 3_000), hit("read", 40), hit("write", 40)], {
      maxBytes: 2_000,
      maxLines: 1_000_000,
    })
    expect(structured.kind).toBe("tool-search-unavailable")
    expect(structured.tools).toEqual([])
    expect(structured.message).toContain("computer")
    expect(structured.message).toContain("no partial schema was disclosed")
    expect(callableAfter(structured)).toEqual([])
  })
})


const outputStore = Layer.mock(ToolOutputStore.Service, {
  bound: (input) => Effect.succeed({ output: input.output, outputPaths: [] }),
})
const it = testEffect(
  AppNodeBuilder.build(ToolRegistry.node, [
    [ToolOutputStore.node, outputStore],
    [ToolPolicyGate.node, bypassedPolicyGate],
  ]),
)

const sessionID = SessionV2.ID.make("ses_near_miss")
const identity = { agent: AgentV2.ID.make("build"), assistantMessageID: SessionMessage.ID.make("msg_near_miss") }

const echo = (label: string) =>
  Tool.make({
    description: "Echo",
    input: Schema.Struct({}),
    output: Schema.Struct({ ran: Schema.String }),
    execute: () => Effect.succeed({ ran: label }),
  })

const dispatcher = () =>
  ToolRegistry.withDeferredDispatcher(
    Tool.makeExternal({
      description: "Call a deferred tool whose schema was returned by tool_search",
      inputSchema: { type: "object" },
      execute: (input, context) => {
        const value = input as { readonly name?: unknown }
        if (!context.invokeDeferred) return Effect.die("test dispatcher was not granted deferred dispatch")
        return context
          .invokeDeferred(typeof value.name === "string" ? value.name : "", {})
          .pipe(Effect.map((output) => ({ structured: output.structured, content: [] })))
      },
    }),
  )

const registerHexTools = (service: ToolRegistry.Interface) =>
  service.register({
    tool_call: dispatcher(),
    read: echo("read"),
    "read-hex": Tool.withDeferred(echo("read-hex")),
    "write-hex": Tool.withDeferred(echo("write-hex")),
  })

const dispatch = (materialized: ToolRegistry.Materialization, name: string) =>
  materialized.settle({
    sessionID,
    ...identity,
    call: { type: "tool-call", id: `call-${name}`, name: "tool_call", input: { name, input: {} } },
  })

describe("tool_call recovers a near miss on a deferred name", () => {
  it.effect("PREMISE: the hyphenated tool is deferred, so it is never in the prompt to be copied from", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* registerHexTools(service)
      const materialized = yield* service.materialize()
      expect(materialized.definitions.map((one) => one.name)).toEqual(["tool_call", "read"])
      expect(materialized.deferred.map((one) => one.definition.name)).toEqual(["read-hex", "write-hex"])
    }),
  )

  it.effect("a separator slip on a disclosed name RESOLVES and the tool runs", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* registerHexTools(service)
      const materialized = yield* service.materialize(() => true, new Set(["read-hex"]))

      expect((yield* dispatch(materialized, "read_hex")).result).toEqual({ type: "json", value: { ran: "read-hex" } })
    }),
  )

  it.effect("CONTROL: the exact name still resolves to the same tool", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* registerHexTools(service)
      const materialized = yield* service.materialize(() => true, new Set(["read-hex"]))

      expect((yield* dispatch(materialized, "read-hex")).result).toEqual({ type: "json", value: { ran: "read-hex" } })
    }),
  )

  it.effect("a tool that is switched off for now says WHY, instead of claiming it was never installed", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      const studio = { open: false }
      yield* service.register({
        tool_call: dispatcher(),
        read: echo("read"),
        "studio-draw": ToolRegistry.withAvailability(
          Tool.withDeferred(echo("studio-draw")),
          Effect.sync(() => (studio.open ? true : { unavailable: "The studio is closed. Start it." })),
        ),
        "plain-switch": ToolRegistry.withAvailability(Tool.withDeferred(echo("plain-switch")), Effect.succeed(false)),
        "resident-switch": ToolRegistry.withAvailability(echo("resident-switch"), Effect.succeed(false)),
      })
      const closed = yield* service.materialize()
      expect(closed.deferred.map((one) => one.definition.name)).toEqual([])
      expect(closed.definitions.map((one) => one.name)).toEqual(["tool_call", "read"])

      const refused = String((yield* dispatch(closed, "studio_draw")).result.value)
      expect(refused).toContain(
        "studio-draw is part of this instance but cannot be used right now: The studio is closed. Start it. Nothing ran.",
      )
      expect(refused).not.toContain("is installed on this instance")
      expect(refused).toContain("do not search for a replacement")
      expect(String((yield* dispatch(closed, "plain-switch")).result.value)).toContain(
        "plain-switch is part of this instance but cannot be used right now: It is switched off on this instance.",
      )
      const direct = yield* closed.settle({
        sessionID,
        ...identity,
        call: { type: "tool-call", id: "call-direct", name: "resident-switch", input: {} },
      })
      expect(String(direct.result.value)).toContain("resident-switch is part of this instance but cannot be used right now")
      expect(String((yield* dispatch(closed, "frobnicate")).result.value)).toContain(
        "No deferred tool called frobnicate is installed on this instance",
      )

      studio.open = true
      const open = yield* service.materialize()
      expect((yield* dispatch(open, "studio-draw")).result).toEqual({ type: "json", value: { ran: "studio-draw" } })
    }),
  )

  it.effect("a genuinely unknown name is refused, and named as INSTALLATION rather than session state", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* registerHexTools(service)
      const materialized = yield* service.materialize(() => true, new Set(["read-hex"]))

      const settled = yield* dispatch(materialized, "frobnicate")
      expect(settled.result.type).toBe("error")
      const text = String(settled.result.value)
      expect(text).toContain("No deferred tool called frobnicate is installed on this instance")
      expect(text).toContain("Callable through tool_call here: read-hex, write-hex.")
      expect(text).not.toContain("Did you mean")
      expect(text).not.toContain("not callable in this session")
    }),
  )

  it.effect("🔴 an UNDISCLOSED tool is EXECUTED, not refused — the disclosure tier is gone", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* registerHexTools(service)
      const materialized = yield* service.materialize(() => true, new Set())

      const settled = yield* dispatch(materialized, "read-hex")
      expect(settled.result).toEqual({ type: "json", value: { ran: "read-hex" } })
    }),
  )
  it.effect("🔴 a near miss on an UNDISCLOSED tool is RECOVERED AND RUNS, not described as withheld", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* registerHexTools(service)
      const materialized = yield* service.materialize(() => true, new Set(["read-hex"]))

      const settled = yield* dispatch(materialized, "write_hex")
      expect(settled.result).toEqual({ type: "json", value: { ran: "write-hex" } })
    }),
  )

  it.effect("CONTROL: an exact resident name is still sent back to the native call, not dispatched", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* registerHexTools(service)
      const materialized = yield* service.materialize(() => true, new Set(["read-hex"]))

      expect(String((yield* dispatch(materialized, "read")).result.value)).toBe(
        "read is a resident provider-native tool already advertised in this turn. " +
          "Call read directly as the tool name; do not use tool_call or tool_search for resident tools.",
      )
    }),
  )

  it.effect("🔴 NEGATIVE CONTROL, INVERTED: with nothing disclosed, the near miss now RESOLVES", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* registerHexTools(service)
      const materialized = yield* service.materialize()

      expect((yield* dispatch(materialized, "read_hex")).result).toEqual({
        type: "json",
        value: { ran: "read-hex" },
      })
      const invented = yield* dispatch(materialized, "frobnicate")
      expect(String(invented.result.value)).toContain("No deferred tool called frobnicate is installed")
    }),
  )
})
