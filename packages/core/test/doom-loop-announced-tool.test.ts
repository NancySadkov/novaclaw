import { describe, expect, test } from "bun:test"
import { announcedToolButCalledNone } from "@novaclaw/core/session/runner/doom-loop"
import type { SessionMessage } from "@novaclaw/schema/session-message"


const assistant = (text: string, tools: readonly string[] = []): SessionMessage.Message =>
  ({
    type: "assistant",
    content: [
      ...(text === "" ? [] : [{ type: "text", text }]),
      ...tools.map((name) => ({ type: "tool", name, state: { status: "completed" } })),
    ],
  }) as never

describe("it must NOT fire on an ordinary finished answer", () => {
  test("a completed summary ending on a statement", () => {
    expect(
      announcedToolButCalledNone([
        assistant(
          "I described all six glyphs: a broken heart, dice, a water droplet, a Kg weight, boots and a corset.",
        ),
      ]),
    ).toBe(false)
  })

  test("a turn that actually called a tool, however it is worded", () => {
    expect(announcedToolButCalledNone([assistant("Let me read the next icon:", ["read"])])).toBe(false)
  })

  test("an intent clause EARLIER in a long answer is normal narration", () => {
    expect(
      announcedToolButCalledNone([
        assistant("I'll explain what I found. The folder holds 400 icons, and every one is 256x256 pixels."),
      ]),
    ).toBe(false)
  })

  test("a question to the user is not an abandoned tool call", () => {
    expect(announcedToolButCalledNone([assistant("Which of the two folders did you mean?")])).toBe(false)
  })

  test("an empty turn belongs to the OTHER detector", () => {
    expect(announcedToolButCalledNone([assistant("")])).toBe(false)
  })

  test("a turn that errored is retry territory, not a stall", () => {
    const base = assistant("Let me look:") as unknown as Record<string, unknown>
    const errored = { ...base, error: { message: "boom" } }
    expect(announcedToolButCalledNone([errored as never])).toBe(false)
  })
})

describe("it MUST fire on the measured failure", () => {
  test("the verbatim turn from the 400-icon run", () => {
    expect(
      announcedToolButCalledNone([
        assistant(
          "I need to describe each of the 400 PNG files in this folder. Given the large number of " +
            "files, I'll need to work through them systematically. Let me start by listing all the " +
            "files to see the complete set, then I'll examine them in batches.\n\n" +
            "First, let me get a complete listing of all files in the folder:",
        ),
      ]),
    ).toBe(true)
  })

  test("a bare trailing colon — the strongest single signal", () => {
    expect(announcedToolButCalledNone([assistant("Now I will read the first icon:")])).toBe(true)
  })

  test("a promise in the final sentence without a colon", () => {
    expect(announcedToolButCalledNone([assistant("The folder has 400 files. Let me open the first one.")])).toBe(true)
    expect(announcedToolButCalledNone([assistant("I'll start by listing the directory.")])).toBe(true)
  })

  test("only the LAST assistant turn is judged", () => {
    expect(
      announcedToolButCalledNone([
        assistant("Let me look:"),
        assistant("Here is what the icon shows: a broken heart."),
      ]),
    ).toBe(false)
  })
})
