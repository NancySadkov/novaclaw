import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { isEmptyAssistantTurn } from "@novaclaw/core/session/runner/doom-loop"
import { MuteSpeech } from "@novaclaw/core/session/runner/mute-speech"
import { Restraint } from "@novaclaw/core/visceral/restraint"
import { Touch } from "@novaclaw/core/visceral/touch"
import { TouchKinds } from "@novaclaw/core/visceral/touch-kinds"

const collect = (events: readonly LLMEvent[]) =>
  Effect.runPromise(Stream.runCollect(MuteSpeech.unsaid(Stream.fromIterable(events), "*Muted.*")).pipe(Effect.map((all) => [...all])))

describe("touches that hold, release, mute and unmute", () => {
  test("the palette carries one built-in touch for each action", () => {
    expect(Touch.ACTIONS.map((action) => Touch.PALETTE.find((kind) => kind.action === action)?.id)).toEqual(["hold", "release", "mute", "unmute"])
  })

  test("a touch of one's own can carry an action, and an override can take a built-in's action away", () => {
    expect(TouchKinds.kindFrom({ label: "Grab wrist", action: "hold" }, "grab_wrist")).toMatchObject({ action: "hold" })
    expect(TouchKinds.kindFrom({ label: "Hold", action: null }, "hold")).not.toHaveProperty("action")
    expect(TouchKinds.kindFrom({ label: "Hold" }, "hold")).toMatchObject({ action: "hold" })
    expect(TouchKinds.kindFrom({ label: "Odd", action: "tie up" }, "odd")).not.toHaveProperty("action")
  })

  test("hold and release, mute and unmute each change only their own half", () => {
    const held = Restraint.after(Restraint.FREE, "hold")
    const both = Restraint.after(held, "mute")
    expect(both).toEqual({ held: true, muted: true })
    expect(Restraint.after(both, "release")).toEqual({ held: false, muted: true })
    expect(Restraint.after(both, "unmute")).toEqual({ held: true, muted: false })
  })

  test("held, a colleague can talk, remember and schedule but not act", () => {
    for (const tool of ["colleague", "messenger", "memo_set", "schedule", "exit", "todowrite"])
      expect(Restraint.allowedWhileHeld(tool, {})).toBe(true)
    for (const tool of ["bash", "read", "write", "edit", "computer", "browser", "webfetch", "websearch", "js", "apply_patch"])
      expect(Restraint.allowedWhileHeld(tool, {})).toBe(false)
    expect(Restraint.allowedWhileHeld("tool_call", { name: "schedule" })).toBe(true)
    expect(Restraint.allowedWhileHeld("tool_call", { name: "computer" })).toBe(false)
  })

  test("muted speech becomes thought, opened once by the feeling of being muted, and tool calls pass untouched", async () => {
    const call = LLMEvent.toolCall({ id: "call-1", name: "bash", input: { command: "ls" } })
    const out = await collect([
      LLMEvent.textStart({ id: "text-0" }),
      LLMEvent.textDelta({ id: "text-0", text: "I want to say " }),
      LLMEvent.textDelta({ id: "text-0", text: "this." }),
      LLMEvent.textEnd({ id: "text-0" }),
      call,
      LLMEvent.textDelta({ id: "text-1", text: "And this." }),
    ])
    expect(out.some((event) => LLMEvent.is.textDelta(event) || LLMEvent.is.textStart(event))).toBe(false)
    const thought = out.filter(LLMEvent.is.reasoningDelta).map((event) => event.text)
    expect(thought).toEqual(["*Muted.*\n\n", "I want to say ", "this.", "And this."])
    expect(out).toContain(call)
    const ids = out.filter(LLMEvent.is.reasoningStart).map((event) => String(event.id))
    expect(ids).toEqual(["muted-0", "muted-1"])
    expect(out.filter(LLMEvent.is.reasoningEnd)).toHaveLength(2)
    expect(LLMEvent.is.reasoningEnd(out.at(-1)!)).toBe(true)
  })

  test("a turn that only spoke while muted is not an empty turn", () => {
    const turn = {
      type: "assistant",
      content: [
        { type: "reasoning", id: "reasoning-0", text: "Answer her." },
        { type: "reasoning", id: "muted-0", text: "*Muted.*\n\nGoodnight." },
      ],
    }
    expect(isEmptyAssistantTurn([turn] as never)).toBe(false)
  })
})
