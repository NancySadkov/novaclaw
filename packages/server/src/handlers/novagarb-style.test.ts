import { describe, expect, test } from "bun:test"
import type { NovaGarb } from "@novaclaw/core/novagarb/service"
import { feltState, offeredStyle, statusView } from "./novagarb"

const status = {
  state: "connected",
  capabilities: {
    speak: {
      ready: true,
      defaultVoice: "kitten:Edith",
      voices: [
        { id: "kitten:Edith", name: "Edith", engine: "kitten", kind: "builtin" },
        { id: "audio8:mine", name: "My voice", engine: "audio8", kind: "cloned" },
      ],
      styles: [
        { id: "joyful", name: "Joyful", engine: "kitten", kind: "mood", note: "Every sentence is spoken in a joyful mood." },
        { id: "sad", name: "Sad", engine: "kitten", kind: "mood" },
        { id: "expressive", name: "Expressive", engine: "kitten", kind: "preset" },
        { id: "whisper", name: "Whispered", engine: "audio8" },
      ],
    },
  },
} as unknown as NovaGarb.Status

describe("the delivery a speak request may name", () => {
  test("the status lists each delivery with the engine it belongs to", () => {
    expect(statusView(status).styles).toEqual([
      { id: "joyful", name: "Joyful", engine: "kitten", kind: "mood", note: "Every sentence is spoken in a joyful mood." },
      { id: "sad", name: "Sad", engine: "kitten", kind: "mood" },
      { id: "expressive", name: "Expressive", engine: "kitten", kind: "preset" },
      { id: "whisper", name: "Whispered", engine: "audio8" },
    ])
    expect(statusView({ state: "off" } as unknown as NovaGarb.Status).styles).toEqual([])
  })

  test("a delivery of the speaking voice's engine is passed on", () => {
    expect(offeredStyle(status, "kitten:Edith", "joyful")).toBe("joyful")
    expect(offeredStyle(status, undefined, " joyful ")).toBe("joyful")
    expect(offeredStyle(status, "My voice", "whisper")).toBe("whisper")
  })

  test("🔴 a delivery the speaking voice cannot do is left out, so the reply is still spoken", () => {
    expect(offeredStyle(status, "audio8:mine", "joyful")).toBeUndefined()
    expect(offeredStyle(status, undefined, "whisper")).toBeUndefined()
    expect(offeredStyle(status, "kitten:Edith", "retired-style")).toBeUndefined()
    expect(offeredStyle(status, "kitten:Edith", "")).toBeUndefined()
  })

  test("🔴 a reply's emotion goes to NovaGarb as a state it lists, and NovaGarb picks the wording", () => {
    const able = {
      ...status,
      capabilities: { ...status.capabilities, emotions: { ready: true, emotions: [{ id: "happy", name: "Happy" }, { id: "sad", name: "Sad" }] } },
    } as unknown as NovaGarb.Status
    expect(feltState(able, "happy")).toBe("happy")
    expect(feltState(able, "Sadness")).toBe("sad")
    expect(feltState(able, "enraged")).toBeUndefined()
    expect(feltState(able, "neutral")).toBeUndefined()
    expect(feltState(able, undefined)).toBeUndefined()
    expect(feltState(status, "happy")).toBeUndefined()
  })
})
