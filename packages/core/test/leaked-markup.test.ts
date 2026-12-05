import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { LeakedMarkup } from "@novaclaw/core/session/runner/leaked-markup"

const shown = (chunks: readonly string[]) => {
  const filter = LeakedMarkup.filter()
  return chunks.map((chunk) => filter.feed(chunk)).join("") + filter.end()
}

describe("tool-call markup a model writes as text never reaches the reply", () => {
  test("a whole block is dropped, even split across chunks at any point", () => {
    const reply = 'Done.<tool_call>{"name":"bash","arguments":{"command":"ls"}}</tool_call> Pixel is fine.'
    expect(shown([reply])).toBe("Done. Pixel is fine.")
    for (let cut = 1; cut < reply.length; cut++)
      expect(shown([reply.slice(0, cut), reply.slice(cut)]), `cut at ${cut}`).toBe("Done. Pixel is fine.")
  })

  test("ordinary text, a lone < and a mention without the closing tag survive", () => {
    expect(shown(["a < b and ", "<tool_c", "ar> stays"])).toBe("a < b and <tool_car> stays")
    expect(shown(["two <", "tool_call"])).toBe("two <tool_call")
    expect(shown(["cut off <tool_call>{\"name\""])).toBe("cut off")
  })

  test("a replacement takes the block's place, wherever the chunks split it", () => {
    const reply = 'Reading.<tool_call>{"name":"read"}</tool_call> after'
    const replaced = (chunks: readonly string[]) => {
      const filter = LeakedMarkup.filter((markup) => (markup.includes("read") ? "~read a~" : undefined))
      return chunks.map((chunk) => filter.feed(chunk)).join("") + filter.end()
    }
    for (let cut = 1; cut < reply.length; cut++)
      expect(replaced([reply.slice(0, cut), reply.slice(cut)]), `cut at ${cut}`).toBe("Reading.~read a~ after")
    expect(replaced(['x<tool_call>{"name":"other"}</tool_call>y'])).toBe("xy")
  })

  test("in a stream the text is flushed before the text ends", () => {
    const events = Effect.runSync(
      Stream.runCollect(
        LeakedMarkup.scrub(
          Stream.fromIterable([
            LLMEvent.textStart({ id: "t" }),
            LLMEvent.textDelta({ id: "t", text: "Hi <tool_" }),
            LLMEvent.textDelta({ id: "t", text: "ca" }),
            LLMEvent.textEnd({ id: "t" }),
            LLMEvent.stepFinish({ index: 0, reason: "stop" }),
          ]),
        ),
      ),
    )
    const text = [...events].flatMap((event) => (LLMEvent.is.textDelta(event) ? [event.text] : [])).join("")
    expect(text).toBe("Hi <tool_ca")
    expect([...events].map((event) => event.type)).toEqual(["text-start", "text-delta", "text-delta", "text-end", "step-finish"])
  })
})
