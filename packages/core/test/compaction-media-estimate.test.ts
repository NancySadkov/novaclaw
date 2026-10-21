import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { DateTime } from "effect"
import { Model } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { SessionMessage } from "@novaclaw/core/session/message"
import { toLLMMessages } from "@novaclaw/core/session/runner/to-llm-message"
import { estimate } from "@novaclaw/core/session/compaction"


const glyph = (name: string) =>
  readFileSync(path.join(import.meta.dir, "..", "..", "app", "public", "assets", "skin", "glyphs", name)).toString(
    "base64",
  )
const CALENDAR = glyph("calendar.png")
const CHATS = glyph("chats.png")

const media = (data = CALENDAR) => ({
  type: "media",
  mediaType: "image/png",
  data: `data:image/png;base64,${data}`,
  filename: "icon.png",
})

const request = (...parts: unknown[]) => ({
  system: ["You describe images."],
  messages: [{ role: "user", content: parts }],
  tools: [],
})

describe("the compaction threshold prices media by measured dimensions, not payload", () => {
  test("one real 256px image lands near its measured 66 tokens", () => {
    const withImage = estimate(request({ type: "text", text: "describe it" }, media()))
    expect(withImage, "the old estimate counted thousands of base64 tokens").toBeLessThan(200)
    expect(withImage, "the measured image charge must not disappear").toBeGreaterThanOrEqual(66)
  })

  test("file size does not change the estimate when dimensions are identical", () => {
    const small = estimate(request(media(CHATS)))
    const large = estimate(request(media(CALENDAR)))
    expect(large).toBe(small)
  })

  test("and it scales with each image's measured patch-grid charge", () => {
    const one = estimate(request(media()))
    const three = estimate(request(media(), media(), media()))
    const perImage = three - one
    expect(perImage).toBeGreaterThan(130)
    expect(perImage).toBeLessThan(240)
  })

  test("a route-specific patch side changes the compaction threshold by that image's exact grid delta", () => {
    const value = request(media())
    const defaultEstimate = estimate(value)
    const fineGridEstimate = estimate(value, 16)

    expect(fineGridEstimate - defaultEstimate).toBe(258 - 66)
  })

  test("text is still counted by its characters", () => {
    const short = estimate(request({ type: "text", text: "x".repeat(40) }))
    const long = estimate(request({ type: "text", text: "x".repeat(4_040) }))
    expect(long - short).toBeGreaterThan(950)
    expect(long - short).toBeLessThan(1_050)
  })
})

describe("the wiring: a real lowered tool result", () => {
  const created = DateTime.makeUnsafe(0)

  const readResultWithImage = () =>
    SessionMessage.Assistant.make({
      id: SessionMessage.ID.make("msg_wiring"),
      type: "assistant",
      agent: "build",
      model: { id: ModelV2.ID.make("model"), providerID: ProviderV2.ID.make("provider") },
      content: [
        SessionMessage.AssistantTool.make({
          type: "tool",
          id: "call_1",
          name: "read",
          state: SessionMessage.ToolStateCompleted.make({
            status: "completed",
            input: {},
            content: [
              { type: "text", text: "Image read successfully" },
              { type: "file", uri: `data:image/png;base64,${CALENDAR}`, mime: "image/png", name: "icon_001.png" },
            ],
            structured: {},
            result: undefined,
          }),
          time: { created, completed: created },
        }),
      ],
      time: { created, completed: created },
    })

  test("an image returned by the READ TOOL is not counted by its base64", () => {
    const model = Model.make({ id: "model", provider: "provider", route: OpenAIChat.route })
    const lowered = toLLMMessages([readResultWithImage()], model, { input: ["text", "image"] })
    expect(JSON.stringify(lowered)).toContain(CALENDAR.slice(0, 200))
    const tokens = estimate({ system: [], messages: lowered, tools: [] })
    expect(tokens).toBeGreaterThanOrEqual(66)
    expect(tokens).toBeLessThan(300)
  })
})
