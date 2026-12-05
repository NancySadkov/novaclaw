import { describe, expect, test } from "bun:test"
import { EmojiPalette } from "../src/visceral/emoji"

const first = (query: string) => EmojiPalette.search(query)[0]?.emoji

describe("the emoji palette", () => {
  test("holds the whole Unicode set in named groups, each emoji named", () => {
    expect(EmojiPalette.GROUPS.map((group) => group.id)).toEqual([
      "smileys", "people", "nature", "food", "travel", "activities", "objects", "symbols", "flags",
    ])
    for (const group of EmojiPalette.GROUPS) {
      expect(group.name).not.toBe("")
      expect(group.entries.length).toBeGreaterThan(50)
    }
    for (const emoji of ["♟️", "🧙", "🪄", "🐉", "🎲", "🏰", "🇺🇦", "🫶"]) expect(EmojiPalette.ALL).toContain(emoji)
    expect(EmojiPalette.named("♟️")?.name).toBe("chess pawn")
    for (const emoji of EmojiPalette.FREQUENT) expect(EmojiPalette.ALL).toContain(emoji)
  })

  test("search finds by name and by keyword, best match first", () => {
    expect(first("chess")).toBe("♟️")
    expect(first("wizard")).toBe("🧙")
    expect(EmojiPalette.search("wizard").map((entry) => entry.emoji)).toContain("🪄")
    expect(first("dragon")).toBe("🐉")
    expect(first("Thumbs UP")).toBe("👍")
    expect(first("red heart")).toBe("❤️")
    expect(first("ukraine")).toBe("🇺🇦")
    expect(first("pawn")).toBe("♟️")
    expect(first("🎲")).toBe("🎲")
  })

  test("every word of the query must match, and nothing matches nothing", () => {
    expect(EmojiPalette.search("chess dragon")).toEqual([])
    expect(EmojiPalette.search("zzqqx")).toEqual([])
    expect(EmojiPalette.search("   ")).toEqual([])
    expect(EmojiPalette.search("face", 5)).toHaveLength(5)
  })
})
