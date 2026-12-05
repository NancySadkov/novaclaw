import { describe, expect, test } from "bun:test"
import { AgentV2 } from "@novaclaw/core/agent"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionMessage } from "@novaclaw/core/session/message"
import { Tool } from "@novaclaw/core/tool/tool"
import { ToolRegistry, nativeDefinitions } from "@novaclaw/core/tool/registry"
import { ToolPolicyGate } from "@novaclaw/core/tool-policy-gate"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { Effect, Layer, Schema } from "effect"
import { testEffect } from "./lib/effect"
import { bypassedPolicyGate, settleTool } from "./lib/tool"

const tool = (name: string, words: number) =>
  ({
    name,
    description: "x ".repeat(words),
    parameters: { type: "object", properties: {} },
  }) as never

const NAMES = (tools: ReadonlyArray<{ name: string }>) => tools.map((t) => t.name)
const has = (definitions: ReadonlyArray<unknown>, budget: number, name: string) =>
  NAMES(nativeDefinitions(definitions as never, budget)).includes(name)

const fat = Array.from({ length: 12 }, (_, i) => tool(`fat_${i}`, 900))
const discovery = [tool("tool_search", 120), tool("tool_call", 120)]
const colleague = tool("colleague", 800)

const outputStore = Layer.mock(ToolOutputStore.Service, {
  bound: (input) => Effect.succeed({ output: input.output, outputPaths: [] }),
})
const it = testEffect(
  AppNodeBuilder.build(ToolRegistry.node, [
    [ToolOutputStore.node, outputStore],
    [ToolPolicyGate.node, bypassedPolicyGate],
  ]),
)

const sessionID = SessionV2.ID.make("ses_disclosure_budget")
const identity = { agent: AgentV2.ID.make("build"), assistantMessageID: SessionMessage.ID.make("msg_disclosure") }
const call = (name: string): ToolRegistry.ExecuteInput => ({
  sessionID,
  ...identity,
  call: { type: "tool-call", id: `call-${name}`, name, input: {} },
})
const message = (settled: ToolRegistry.Settlement) => {
  expect(settled.result.type).toBe("error")
  return String(settled.result.value)
}
const echo = () =>
  Tool.make({
    description: "Echo",
    input: Schema.Struct({}),
    output: Schema.Struct({ ok: Schema.Boolean }),
    execute: () => Effect.succeed({ ok: true }),
  })

describe("nativeDefinitions — the disclosure budget", () => {
  test("🔴 colleague survives a budget far too small for anything else", () => {
    const definitions = [...discovery, colleague, ...fat]
    expect(has(definitions, 1, "colleague")).toBe(true)
    expect(has(definitions, 1, "tool_search")).toBe(true)
    expect(has(definitions, 1, "tool_call")).toBe(true)
  })

  test("🔴 a tool the harness tells the model to call by name is never deferred: exit, the plan and the memo pair", () => {
    const named = [tool("exit", 600), tool("todowrite", 500), tool("memo_set", 400), tool("memo_clear", 300)]
    const definitions = [...discovery, colleague, ...fat, ...named]
    for (const name of ["exit", "todowrite", "memo_set", "memo_clear"]) expect(has(definitions, 1, name)).toBe(true)
  })

  test("the budget still defers the fat tools — this is not 'disclose everything'", () => {
    const definitions = [...discovery, colleague, ...fat]
    const disclosed = NAMES(nativeDefinitions(definitions as never, 400))
    expect(disclosed).not.toContain("fat_11")
    expect(disclosed.length).toBeLessThan(definitions.length)
  })

  test("colleague is disclosed even when it is the LAST thing that would fit", () => {
    const definitions = [...discovery, ...fat, tool("colleague", 4000)]
    expect(has(definitions, 300, "colleague")).toBe(true)
  })

  test("no budget at all means everything is disclosed — the rule only bites when asked", () => {
    const definitions = [...discovery, colleague, ...fat]
    expect(NAMES(nativeDefinitions(definitions as never))).toHaveLength(definitions.length)
  })
})

describe("an installed tool runs whether or not its schema was disclosed", () => {
  it.effect("settles a deferred tool called directly, with nothing discovered", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* service.register({ read: echo(), rare: Tool.withDeferred(echo()) })
      const materialized = yield* service.materialize()

      expect(materialized.definitions.map((definition) => definition.name)).toEqual(["read"])
      expect((yield* materialized.settle(call("rare"))).result).toEqual({ type: "json", value: { ok: true } })
    }),
  )

  it.effect("still refuses a tool the permission ruleset withdrew — the real gate, unchanged", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* service.register({ read: echo(), rare: Tool.withDeferred(echo()) })
      const denied = yield* service.materialize((name) => name !== "rare")

      expect(message(yield* denied.settle(call("rare")))).toContain("Available tools: read.")
    }),
  )

  it.effect("names an undisclosed tool in the horizon, because it can in fact be called", () =>
    Effect.gen(function* () {
      const service = yield* ToolRegistry.Service
      yield* service.register({ read: echo(), rare: Tool.withDeferred(echo()) })

      expect(message(yield* settleTool(service, call("nosuchtool")))).toContain("rare")
    }),
  )
})
