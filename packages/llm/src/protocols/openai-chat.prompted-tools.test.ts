import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { request as makeRequest } from "../llm"
import { Model, ToolDefinition } from "../schema"
import { OpenAIChat } from "./openai-chat"
import { PromptedTools } from "./utils/prompted-tools"
import { recoverToolCallsFromText } from "./utils/tool-recovery"


const tool = ToolDefinition.make({
  name: "write",
  description: "Write a file.",
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
  },
})

const request = (over: Record<string, unknown> = {}) =>
  makeRequest({
    model: Model.make({ id: "qwen3.6-35b", provider: "dgx-spark", route: OpenAIChat.route }),
    system: "You are Nova.",
    prompt: "hi",
    tools: [tool],
    ...over,
  } as never)

const body = (over: Record<string, unknown> = {}) =>
  Effect.runSync(OpenAIChat.protocol.body.from(request(over))) as Record<string, unknown>

describe("the prompted tool channel", () => {
  test("native is the default — the body still carries the tools array", () => {
    const native = body()
    expect(Array.isArray(native["tools"])).toBe(true)
    expect(String(native["messages"] && JSON.stringify(native["messages"]))).not.toContain("# Tools")
  })

  test("🔴 prompted omits `tools` AND describes them — never one without the other", () => {
    const prompted = body({ toolChannel: "prompted" })
    expect(prompted["tools"]).toBeUndefined()
    const system = (prompted["messages"] as Array<{ role: string; content: string }>)[0]
    expect(system?.role).toBe("system")
    expect(system?.content).toContain("You are Nova.")
    expect(system?.content).toContain("# Tools")
    expect(system?.content).toContain("write")
    expect(system?.content).toContain('"required":["path","content"]')
  })

  test("prompted drops `tool_choice` too — there is nothing on the wire to choose between", () => {
    const prompted = body({ toolChannel: "prompted", toolChoice: { type: "tool", name: "write" } as never })
    expect(prompted["tool_choice"]).toBeUndefined()
  })

  test("🔴 the description is added as ONE system message, not a second one", () => {
    const prompted = body({ toolChannel: "prompted" })
    const systems = (prompted["messages"] as Array<{ role: string }>).filter((m) => m.role === "system")
    expect(systems).toHaveLength(1)
  })

  test("a prompted request with no system prompt still gets the section", () => {
    const prompted = body({ toolChannel: "prompted", system: [] })
    const system = (prompted["messages"] as Array<{ role: string; content: string }>)[0]
    expect(system?.content).toContain("# Tools")
  })

  test("no tools means no section — instructions for zero tools can only be misapplied", () => {
    expect(PromptedTools.promptedToolsSection([])).toBeUndefined()
  })

  test("🔴 what the prompt ASKS for is what the recovery reads back", () => {
    expect(PromptedTools.INSTRUCTION).toContain('{"name":"<tool name>","arguments":{')
    expect(PromptedTools.INSTRUCTION).not.toContain("<tool_call>")
    const answer = '{"name":"write","arguments":{"path":"a.txt","content":"hi"}}'
    const [call] = recoverToolCallsFromText(answer, ["write"])
    expect(call?.name).toBe("write")
    expect(JSON.parse(call!.arguments)).toEqual({ path: "a.txt", content: "hi" })
  })

  test("🔴 the MODEL can carry the channel, so a config override reaches it", () => {
    const prompted = body({
      model: Model.make({
        id: 'qwen3.6-35b',
        provider: 'dgx-spark',
        route: OpenAIChat.route,
        compatibility: { toolChannel: 'prompted' },
      }),
    })
    expect(prompted['tools']).toBeUndefined()
    expect((prompted['messages'] as Array<{ content: string }>)[0]?.content).toContain('# Tools')
  })

  test("🔴 an explicit request channel BEATS the model's — one call, one way", () => {
    const native = body({
      model: Model.make({
        id: 'qwen3.6-35b',
        provider: 'dgx-spark',
        route: OpenAIChat.route,
        compatibility: { toolChannel: 'prompted' },
      }),
      toolChannel: 'native',
    })
    expect(Array.isArray(native['tools'])).toBe(true)
  })

  test("🔴 `tools` stays populated on the request — it IS the recovery whitelist", () => {
    expect(request({ toolChannel: "prompted" }).tools.map((item) => item.name)).toEqual(["write"])
  })
})
