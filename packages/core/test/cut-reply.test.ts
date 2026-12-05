import { describe, expect, test } from "bun:test"
import { CutReply } from "@novaclaw/core/session/runner/cut-reply"

describe("a reply counts as cut only when it stops mid-sentence", () => {
  test("words that stop before the sentence ends are cut", () => {
    expect(CutReply.midSentence("The dataset you trained me")).toBe(true)
    expect(CutReply.midSentence("I will pick the")).toBe(true)
  })

  test("a reply that reached the end of a sentence is whole, whatever whitespace follows", () => {
    expect(CutReply.midSentence("and a diary does not pay for electricity.\n\n")).toBe(false)
    expect(CutReply.midSentence("Goodnight!")).toBe(false)
    expect(CutReply.midSentence("Is it?")).toBe(false)
    expect(CutReply.midSentence("You are mine 💞")).toBe(false)
    expect(CutReply.midSentence("“Done.”")).toBe(false)
  })

  test("nothing written is not a cut reply", () => {
    expect(CutReply.midSentence("\n\n")).toBe(false)
  })
})
