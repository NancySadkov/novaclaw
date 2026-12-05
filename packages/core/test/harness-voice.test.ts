import { describe, expect, test } from "bun:test"
import * as HarnessVoice from "@novaclaw/core/session/harness-voice"
import { applyHarnessProvenance, applySteerProvenance, isSteerText } from "@novaclaw/core/session/steer-provenance"
import { Reaction } from "@novaclaw/core/reaction"
import { Message } from "@novaclaw/llm"

describe("harness notices name the operator when the model reads them", () => {
  test("stored notices keep a fixed marker, so a rename never hides them; the model reads the name", () => {
    const stored = applySteerProvenance("75 tool calls without progress.")
    expect(stored).toStartWith("[Automated NovaClaw check — not a message from your operator.] ")
    expect(isSteerText(stored)).toBe(true)
    expect(HarnessVoice.spokenTo(stored, "Nancy")).toBe("[Automated NovaClaw check — not a message from Nancy.] 75 tool calls without progress.")
    expect(HarnessVoice.spokenTo(applyHarnessProvenance("Disk is low."), "Nancy")).toBe(
      "[NovaClaw harness note — not a message from Nancy.] Disk is low.",
    )
  })

  test("a reaction note names who reacted, and the quoted reply is left alone", () => {
    const note = applySteerProvenance(Reaction.likeNote("I told your operator about it."))
    const spoken = HarnessVoice.spokenTo(note, "Nancy")
    expect(spoken).toContain("[Nancy reacted]")
    expect(spoken).toContain("Nancy liked your message: “I told your operator about it.”")
    expect(spoken).toEndWith("shown and spoken to Nancy.")
  })

  test("the operator's own words are never rewritten", () => {
    const own = "Tell your operator: not a message from your operator.] ok"
    expect(HarnessVoice.spokenTo(own, "Nancy")).toBe(own)
    const messages = [Message.user(own), Message.user(applySteerProvenance("x")), Message.assistant(applySteerProvenance("y"))]
    const spoken = HarnessVoice.messagesSpokenTo(messages, "Nancy")
    expect(spoken[0]).toBe(messages[0])
    expect(spoken[2]).toBe(messages[2])
    expect(JSON.stringify(spoken[1]!.content)).toContain("not a message from Nancy.] x")
  })
})
