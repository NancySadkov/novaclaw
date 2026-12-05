import { describe, expect, test } from "bun:test"
import { Reaction } from "../src/reaction"
import { EmojiPalette } from "../src/visceral/emoji"
import { applySteerProvenance } from "../src/session/steer-provenance"

describe("a reaction", () => {
  test("only an emoji is a reaction", () => {
    for (const emoji of ["\u{1F44D}", "\u{2764}\u{FE0F}", "\u{1F602}", "\u{1F469}\u{200D}\u{1F4BB}", "\u{1F1FA}\u{1F1E6}", "\u{1F642}\u{1F642}", "#\u{FE0F}\u{20E3}", "7\u{FE0F}\u{20E3}"])
      expect(Reaction.isEmoji(emoji)).toBe(true)
    for (const text of ["", "ok", "👍 great", "1", "a😀", "😀".repeat(20)]) expect(Reaction.isEmoji(text)).toBe(false)
  })

  test("every emoji the picker offers is one the reaction rule accepts", () => {
    expect(EmojiPalette.ALL.length).toBeGreaterThan(1800)
    expect(EmojiPalette.ALL.filter((emoji) => !Reaction.isEmoji(emoji))).toEqual([])
    expect(new Set(EmojiPalette.ALL).size).toBe(EmojiPalette.ALL.length)
  })

  test("one reaction per reactor: the same one again takes it back, a new one replaces it", () => {
    const agent = { emoji: "❤️", by: "agent" as const }
    const like = { emoji: Reaction.LIKE, by: "owner" as const }
    const liked = Reaction.toggle([agent], like)
    expect(liked).toEqual([agent, like])
    expect(Reaction.has(liked, like)).toBe(true)
    expect(Reaction.toggle(liked, like)).toEqual([agent])
    expect(Reaction.toggle(liked, { emoji: "😂", by: "agent" })).toEqual([like, { emoji: "😂", by: "agent" }])
  })
})

describe("a like reaches the colleague as a note that asks for nothing", () => {
  test("🔴 the note quotes the reply and says an answer is optional", () => {
    const note = Reaction.likeNote("The build is green and the release is out.")
    expect(note).toContain("“The build is green and the release is out.”")
    expect(note).toContain("only if you really, really feel like it")
    expect(Reaction.isLikeNote(applySteerProvenance(note))).toBe(true)
    expect(Reaction.isLikeNote("Please fix the build")).toBe(false)
  })

  test("🔴 a turn that answers a like may end without a word", () => {
    const note = applySteerProvenance(Reaction.likeNote("Done."))
    expect(Reaction.answersLikeNote([{ type: "user", text: "hi" }, { type: "assistant" }, { type: "user", text: note }])).toBe(true)
    expect(Reaction.answersLikeNote([{ type: "user", text: note }, { type: "assistant" }, { type: "user", text: "and now?" }])).toBe(false)
  })

  test("the reply quoted is the written answer, or the answer handed over through exit", () => {
    expect(Reaction.replyText({ content: [{ type: "reasoning", text: "hmm" }, { type: "text", text: " Hi! " }] })).toBe("Hi!")
    expect(Reaction.replyText({ content: [{ type: "tool" }], acceptedExit: { result: "Report ready." } })).toBe("Report ready.")
  })
})
