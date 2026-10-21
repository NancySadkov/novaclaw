import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Effect, Schema } from "effect"
import { OpenAIChat } from "../protocols/openai-chat"
import { ResponseFormat, type LLMRequest } from "./messages"


const SOURCE = readFileSync(join(import.meta.dir, "messages.ts"), "utf8")

export const declaredMembers = (source: string): string[] => {
  const start = source.indexOf("export const ResponseFormat = Schema.Union([")
  if (start < 0) return []
  const end = source.indexOf("])", start)
  if (end < 0) return []
  return [...source.slice(start, end).matchAll(/Schema\.Literal\("([^"]+)"\)/g)].map((match) => match[1]!)
}

const SAMPLES: Record<string, Record<string, unknown>> = {
  text: { type: "text" },
  json: { type: "json", schema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] } },
}

const request = (patch: Record<string, unknown>) =>
  ({
    model: { id: "qwen3.6-35b" },
    system: [],
    messages: [{ role: "user", content: [{ type: "text", text: "Say hello." }] }],
    tools: [],
    ...patch,
  }) as unknown as LLMRequest

const body = (patch: Record<string, unknown>) =>
  Effect.runSync(OpenAIChat.protocol.body.from(request(patch))) as Record<string, unknown>

const decodes = (value: unknown) =>
  Effect.runSyncExit(Schema.decodeUnknownEffect(ResponseFormat)(value))._tag === "Success"

describe("ResponseFormat is a CLOSED set and every member is reachable (ruling 10)", () => {
  test("the pinned member set — adding one fails here until it has a lowering", () => {
    expect(
      declaredMembers(SOURCE).length,
      "could not read the ResponseFormat union out of messages.ts",
    ).toBeGreaterThan(0)
    expect(declaredMembers(SOURCE).sort()).toEqual(["json", "text"])
    expect(Object.keys(SAMPLES).sort()).toEqual(declaredMembers(SOURCE).sort())
  })

  test("NEGATIVE CONTROL: the extractor really reads members, and really sees a third one", () => {
    const synthetic = `export const ResponseFormat = Schema.Union([
      Schema.Struct({ type: Schema.Literal("text") }),
      Schema.Struct({ type: Schema.Literal("json"), schema: JsonSchema }),
      Schema.Struct({ type: Schema.Literal("tool"), tool: ToolDefinition }),
    ]).pipe(Schema.toTaggedUnion("type"))`
    expect(declaredMembers(synthetic)).toEqual(["text", "json", "tool"])
    expect(declaredMembers('const Something = Schema.Literal("text")')).toEqual([])
  })

  test("every pinned member REACHES the wire — declared is not reachable", () => {
    for (const member of declaredMembers(SOURCE)) {
      const sample = SAMPLES[member]!
      const result = body({ responseFormat: sample })
      expect(result.response_format, `responseFormat \`${member}\` produced no response_format`).toBeDefined()
    }
  })

  test("NEGATIVE CONTROL: a member with no lowering is REFUSED BY NAME, never dropped (ruling 2)", () => {
    const error = Effect.runSync(
      OpenAIChat.protocol.body.from(request({ responseFormat: { type: "tool" } })).pipe(Effect.flip),
    )
    expect(error.reason).toMatchObject({ _tag: "InvalidRequest" })
    expect(String((error.reason as { message: string }).message)).toContain("responseFormat `tool`")
  })
})

describe("the deletion is real at the SCHEMA, not only in the source text", () => {
  test("the two live members decode", () => {
    expect(decodes({ type: "text" })).toBe(true)
    expect(decodes({ type: "json", schema: { type: "object" } })).toBe(true)
  })

  test("`tool` no longer decodes — the member is gone, not merely unlowered", () => {
    expect(decodes({ type: "tool", tool: { name: "write", description: "", inputSchema: {} } })).toBe(false)
    expect(decodes({ type: "json" })).toBe(false)
    expect(decodes({ type: "hologram" })).toBe(false)
  })
})
