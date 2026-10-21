import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Effect } from "effect"
import { request as makeRequest } from "../llm"
import { Model, ToolDefinition } from "../schema"
import { AnthropicMessages } from "./anthropic-messages"
import { Gemini } from "./gemini"
import { OpenAIChat } from "./openai-chat"
import { OpenAIResponses } from "./openai-responses"


const tool = ToolDefinition.make({
  name: "write",
  description: "Write a file.",
  inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
})

type BodyFrom = (request: ReturnType<typeof makeRequest>) => Effect.Effect<Record<string, unknown>>

const WIRES = [
  { id: "openai-chat", route: OpenAIChat.route, from: OpenAIChat.protocol.body.from as unknown as BodyFrom },
  { id: "openai-responses", route: OpenAIResponses.route, from: OpenAIResponses.protocol.body.from as unknown as BodyFrom },
  {
    id: "anthropic-messages",
    route: AnthropicMessages.route,
    from: AnthropicMessages.protocol.body.from as unknown as BodyFrom,
  },
  { id: "gemini", route: Gemini.route, from: Gemini.protocol.body.from as unknown as BodyFrom },
] as const

const body = (wire: (typeof WIRES)[number], toolChannel?: "native" | "prompted") =>
  Effect.runSync(
    wire.from(
      makeRequest({
        model: Model.make({ id: "m", provider: "p", route: wire.route }),
        system: "You are Nova.",
        prompt: "hi",
        tools: [tool],
        ...(toolChannel === undefined ? {} : { toolChannel }),
      } as never),
    ),
  ) as Record<string, unknown>

const instructionText = (wire: (typeof WIRES)[number], sent: Record<string, unknown>): string =>
  wire.id === "gemini"
    ? JSON.stringify(sent["systemInstruction"] ?? "")
    : wire.id === "anthropic-messages"
      ? JSON.stringify(sent["system"] ?? "")
      : wire.id === "openai-responses"
        ? JSON.stringify(sent["input"] ?? "")
        : JSON.stringify(sent["messages"] ?? "")

describe("the prompted channel reaches every protocol", () => {
  for (const wire of WIRES) {
    test(`${wire.id}: native still sends the tools array`, () => {
      const sent = body(wire)
      expect(sent["tools"]).toBeDefined()
      expect(instructionText(wire, sent)).not.toContain("# Tools")
    })

    test(`🔴 ${wire.id}: prompted omits the tools AND describes them`, () => {
      const sent = body(wire, "prompted")
      expect(sent["tools"], `${wire.id} still sent a tools array on the prompted channel`).toBeUndefined()
      const instructions = instructionText(wire, sent)
      expect(instructions, `${wire.id} omitted the tools without describing them`).toContain("# Tools")
      expect(instructions).toContain("write")
      expect(instructions).toContain("You are Nova.")
    })
  }

  test("⛔ a protocol added without lowering the channel fails HERE, by name", () => {
    const dir = path.resolve(import.meta.dir)
    const modules = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
      .filter((name) => fs.readFileSync(path.join(dir, name), "utf8").includes("Protocol.make("))
      .map((name) => name.replace(/\.ts$/, ""))
    expect(modules.sort()).toEqual(WIRES.map((wire) => wire.id).sort())
  })
})
