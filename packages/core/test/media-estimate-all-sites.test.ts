import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { DateTime } from "effect"
import { Token } from "@novaclaw/core/util/token"
import { SessionMessage } from "@novaclaw/core/session/message"
import { estimateMessage } from "@novaclaw/core/session/runner/context-pack"
import { outputTokens } from "@novaclaw/core/session/compaction-prune"


const created = DateTime.makeUnsafe(0)
const GLYPH = path.join(import.meta.dir, "..", "..", "app", "public", "assets", "skin", "glyphs", "calendar.png")
const BIG = readFileSync(GLYPH).toString("base64")

const imageToolPart = () =>
  SessionMessage.AssistantTool.make({
    type: "tool",
    id: "call_1",
    name: "read",
    state: SessionMessage.ToolStateCompleted.make({
      status: "completed",
      input: {},
      content: [
        { type: "text", text: "Image read successfully" },
        { type: "file", uri: `data:image/png;base64,${BIG}`, mime: "image/png", name: "icon_001.png" },
      ],
      structured: {},
      result: undefined,
    }),
    time: { created, completed: created },
  })

const assistantWithImage = () =>
  SessionMessage.Assistant.make({
    id: SessionMessage.ID.make("msg_media"),
    type: "assistant",
    agent: "build",
    model: { id: "model" as never, providerID: "provider" as never },
    content: [imageToolPart()],
    time: { created, completed: created },
  })

const NAIVE = Math.round(BIG.length / 4)

describe("every site that prices content prices an image the same way", () => {
  test("the shared estimator itself", () => {
    const part = { type: "file", uri: `data:image/png;base64,${BIG}`, mime: "image/png" }
    expect(Token.estimateStructured(part)).toBeGreaterThanOrEqual(66)
    expect(Token.estimateStructured(part)).toBeLessThan(200)
    expect(NAIVE).toBeGreaterThan(5_000)
  })

  test("context-pack's estimateMessage, on a real assistant message", () => {
    const tokens = estimateMessage(assistantWithImage() as never)
    expect(tokens, "a real icon must reach its measured 66-token dimensions").toBeGreaterThanOrEqual(66)
    expect(tokens, "an image must not cost thousands of tokens of window").toBeLessThan(500)
  })

  test("compaction-prune's outputTokens, on a real completed tool state", () => {
    const tokens = outputTokens(imageToolPart() as never)
    expect(tokens, "a real icon must reach its measured 66-token dimensions").toBeGreaterThanOrEqual(66)
    expect(tokens, "erasing this image reclaims ~66 provider tokens, not its base64 length").toBeLessThan(500)
  })

  test("a TEXT tool result is still priced by its characters", () => {
    const textual = SessionMessage.AssistantTool.make({
      type: "tool",
      id: "call_2",
      name: "read",
      state: SessionMessage.ToolStateCompleted.make({
        status: "completed",
        input: {},
        content: [{ type: "text", text: "x".repeat(40_000) }],
        structured: {},
        result: undefined,
      }),
      time: { created, completed: created },
    })
    expect(outputTokens(textual as never)).toBeGreaterThan(9_000)
  })
})

describe("an unstringifiable value is expensive, not free", () => {
  test("a circular structure retains the text it actually contains", () => {
    const circular: Record<string, unknown> = { type: "text", text: "x".repeat(400) }
    circular["self"] = circular
    expect(Token.estimateStructured(circular)).toBeGreaterThan(100)
    expect(Token.estimateStructured(circular)).toBeLessThan(200)
  })

  test("a hostile getter saturates at a finite safe estimate", () => {
    const hostile = Object.defineProperty({}, "value", {
      enumerable: true,
      get: () => {
        throw new Error("no inspection")
      },
    })
    expect(Token.estimateStructured(hostile)).toBe(Number.MAX_SAFE_INTEGER)
  })
})
